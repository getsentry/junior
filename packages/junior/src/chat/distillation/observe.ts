import * as z from "zod";
import type { BaseContext } from "@/base-context";
import type { HistoryDistillationHooks } from "@/chat/core-hooks/core-registration";
import { logWarn, setSpanAttributes } from "@/chat/logging";
import { getModelContextBudget } from "@/chat/pi/context-budget";
import { estimateModelTextTokens } from "@/chat/pi/token-estimate";
import {
  createPluginModel,
  createPluginReranker,
} from "@/chat/plugin-hooks/model";
import { usdToMicroUsd } from "@/db/micro-usd";
import { compactionDetailsSchema } from "@/threads/compaction-event";
import type { ThreadsContext } from "@/threads/context";
import type { ThreadEvent } from "@/threads/history";
import { projectThreadEvents } from "@/threads/pi-messages";
import {
  entriesAfterSummary,
  latestInstructions,
  pendingSegments,
  renderSegment,
  sourceEntries,
  summaryEntry,
  totalTokens,
  unreadEntries,
  type SourceEntry,
} from "./history";
import {
  COVERED_UNREAD_RATIO,
  DISTILLATION_FLOOR_RATIO,
  DISTILLED_CONTEXT_RATIO,
  IN_TURN_UNREAD_TOKENS,
  KEPT_SEGMENTS_BUDGET_RATIO,
  MAX_MERGED_OUTPUT_TOKENS,
  MAX_SEGMENT_OUTPUT_TOKENS,
  MIN_MERGED_OUTPUT_TOKENS,
  NEWEST_SEGMENTS_KEPT,
  RAW_TAIL_TOKENS,
} from "./limits";
import { threadOptedIn } from "./preference";
import {
  CONSOLIDATION_SYSTEM,
  consolidationUser,
  DISTILLATION_SYSTEM,
  distillationUser,
} from "./prompt";
import {
  DISTILLATION_REGISTRATION_NAME,
  liveSegments,
  loadSegments,
  type NewSegment,
  type Segment,
  storeSegment,
} from "./segments";

const observerOutputSchema = z
  .object({
    observations: z.string().min(1).describe("One dated observation per line."),
  })
  .strict();

type ObserverApp = Pick<BaseContext, "config" | "sql"> &
  Pick<ThreadsContext, "stores">;

function segmentOutputTokens(sourceTokens: number): number {
  return Math.min(
    Math.ceil(10 * Math.sqrt(sourceTokens)),
    MAX_SEGMENT_OUTPUT_TOKENS,
  );
}

function mergedOutputTokens(sourceTokens: number): number {
  return Math.max(
    MIN_MERGED_OUTPUT_TOKENS,
    Math.min(Math.ceil(sourceTokens * 0.25), MAX_MERGED_OUTPUT_TOKENS),
  );
}

function windowTokens(
  modelId: string,
  contextWindowTokens: number,
  ratio: number,
): number {
  return Math.floor(
    getModelContextBudget(modelId, contextWindowTokens).contextWindow * ratio,
  );
}

function segmentTokens(segments: readonly Segment[]): number {
  return segments.reduce((sum, { tokens }) => sum + tokens, 0);
}

async function readThread(
  app: ObserverApp,
  threadId: string,
  requestedModelId?: string,
) {
  const events = await app.stores.events.loadCurrentHistory(threadId);
  const { messages, provenance, replacementSeq, seqs } =
    projectThreadEvents(events);
  const modelId =
    requestedModelId ??
    messages
      .flatMap((message) =>
        message.role === "assistant" ? [message.model] : [],
      )
      .at(-1) ??
    app.config.bot.modelId;
  const entries = sourceEntries({
    modelId,
    entries: messages.map((message, index) => ({
      message,
      provenance: provenance[index],
      seq: seqs[index]!,
    })),
  });
  let stored = await loadSegments(app, threadId);
  const summary = summarySegment(
    events.find(({ seq }) => seq === replacementSeq),
    entries,
    stored,
    modelId,
  );
  if (summary) {
    await storeSegment(app, threadId, summary);
    stored = await loadSegments(app, threadId);
  }
  const { current: segments, originals } = liveSegments(stored);
  return {
    entries: entriesAfterSummary(entries, replacementSeq),
    historyVersion: events.at(-1)?.historyVersion ?? 0,
    modelId,
    originals,
    query: latestInstructions(entries),
    pending: pendingSegments(unreadEntries(entries, replacementSeq, segments)),
    segments,
  };
}

function summarySegment(
  replacement: ThreadEvent | undefined,
  entries: readonly SourceEntry[],
  stored: readonly Segment[],
  modelId: string,
): NewSegment | undefined {
  if (
    replacement?.data.type !== "compaction" &&
    replacement?.data.type !== "handoff"
  ) {
    return undefined;
  }
  const { data, seq: summarySeq } = replacement;
  const summary = summaryEntry(entries, summarySeq);
  if (
    !summary ||
    stored.some((segment) => segment.summarySeq === summarySeq) ||
    (data.type === "compaction" &&
      compactionDetailsSchema.safeParse(data.details).data?.reason ===
        "distillation")
  ) {
    return undefined;
  }
  const kept = entriesAfterSummary(entries, summarySeq);
  const keptSeq =
    kept.find(({ seq }) => seq !== summarySeq)?.seq ?? summarySeq + 1;
  const observations = data.summary ?? summary.text;
  return {
    firstSeq: 0,
    lastSeq: keptSeq - 1,
    observations,
    tokens: estimateModelTextTokens(observations, modelId),
    generation: 0,
    summarySeq,
  };
}

function observer(app: ObserverApp, signal: AbortSignal) {
  const model = createPluginModel(
    app.config,
    DISTILLATION_REGISTRATION_NAME,
    {},
    { signal },
  );
  return async (system: string, prompt: string, maxTokens: number) => {
    try {
      const { costUsd, object } = await model.completeObject({
        system,
        prompt: `${prompt}\nWrite at most ${maxTokens} tokens.`,
        schema: observerOutputSchema,
        maxTokens,
      });
      return {
        observations: object.observations.trim(),
        ...(costUsd === undefined ? undefined : { costUsd }),
      };
    } catch (error) {
      logWarn("context_distillation.failed", {
        "error.type": error instanceof Error ? error.name : typeof error,
      });
      return undefined;
    }
  };
}

async function rankSegments(
  app: ObserverApp,
  segments: readonly Segment[],
  query: string,
): Promise<{ costUsd?: number; scores: number[] }> {
  try {
    return await createPluginReranker(
      app.config,
      DISTILLATION_REGISTRATION_NAME,
    ).rerank({
      query,
      documents: segments.map(({ observations }) => observations),
    });
  } catch (error) {
    logWarn("context_distillation.rank_failed", {
      "error.type": error instanceof Error ? error.name : typeof error,
    });
    return { scores: segments.map(({ lastSeq }) => lastSeq) };
  }
}

function segmentsToMerge(
  older: readonly Segment[],
  scores: readonly number[],
  tokensLeft: number,
): Segment[] {
  const ranked = older
    .map((segment, index) => ({ segment, score: scores[index]! }))
    .sort((left, right) => right.score - left.score)
    .map(({ segment }) => segment);
  const firstOver = ranked.findIndex(
    (_, index) => segmentTokens(ranked.slice(0, index + 1)) > tokensLeft,
  );
  const merged = new Set(firstOver < 0 ? [] : ranked.slice(firstOver));
  return older.filter((segment) => merged.has(segment));
}

export function historyDistillation(
  app: ObserverApp,
): HistoryDistillationHooks {
  return {
    optedIn: async (threadId) => await threadOptedIn(app, threadId),

    async progress({
      duringTurn,
      promptTokens,
      threadId,
      replacementSeq,
      ...history
    }) {
      if (!(await threadOptedIn(app, threadId))) return undefined;
      const { current } = liveSegments(await loadSegments(app, threadId));
      const unread = unreadEntries(
        sourceEntries(history),
        replacementSeq,
        current,
      );
      const unreadTokens = totalTokens(unread);
      const ofWindow = (ratio: number) =>
        windowTokens(
          history.modelId,
          app.config.bot.contextWindowTokens,
          ratio,
        );
      return {
        due:
          promptTokens >= ofWindow(DISTILLATION_FLOOR_RATIO) &&
          (!duringTurn || unreadTokens >= IN_TURN_UNREAD_TOKENS) &&
          pendingSegments(unread).length > 0,
        covers:
          current.length > 0 && unreadTokens <= ofWindow(COVERED_UNREAD_RATIO),
      };
    },

    async observe(threadId, signal) {
      const observe = observer(app, signal);
      let written = 0;
      let merged = 0;
      let workerUsd = 0;
      const finish = (outcome: "written" | "failed") => {
        setSpanAttributes({
          "app.distillation.outcome": outcome,
          "app.distillation.segments_written": written,
          "app.distillation.segments_merged": merged,
          "app.distillation.worker_cost_micro_usd": usdToMicroUsd(workerUsd),
        });
        return outcome === "written";
      };
      const store = async (
        modelId: string,
        result: { costUsd?: number; observations: string },
        segment: Pick<
          Segment,
          "firstSeq" | "generation" | "lastSeq" | "replaces"
        >,
      ) => {
        workerUsd += result.costUsd ?? 0;
        await storeSegment(app, threadId, {
          ...segment,
          ...result,
          tokens: estimateModelTextTokens(result.observations, modelId),
        });
      };

      let thread = await readThread(app, threadId);
      /* oxlint-disable no-await-in-loop -- Each segment is stored before the next one starts. */
      while (thread.pending[0]) {
        const [source] = thread.pending;
        const date = new Date(source[0]!.message.timestamp)
          .toISOString()
          .slice(0, 10);
        const result = await observe(
          DISTILLATION_SYSTEM,
          distillationUser({
            date,
            messages: renderSegment(source),
            priorObservations: thread.segments.at(-1)?.observations,
          }),
          segmentOutputTokens(totalTokens(source)),
        );
        if (!result) return finish("failed");
        result.observations = `Date: ${date}\n${result.observations}`;
        await store(thread.modelId, result, {
          firstSeq: source[0]!.seq,
          lastSeq: source.at(-1)!.seq,
          generation: 0,
        });
        written += 1;
        thread = await readThread(app, threadId);
      }
      /* oxlint-enable no-await-in-loop */

      const { modelId, originals, query, segments } = thread;
      const budgetTokens = windowTokens(
        modelId,
        app.config.bot.contextWindowTokens,
        DISTILLED_CONTEXT_RATIO,
      );
      const older = originals.slice(0, -NEWEST_SEGMENTS_KEPT);
      if (segmentTokens(segments) <= budgetTokens || older.length === 0) {
        return finish("written");
      }
      const alwaysKept = [
        ...segments.filter(({ summarySeq }) => summarySeq !== undefined),
        ...originals.slice(-NEWEST_SEGMENTS_KEPT),
      ];
      const ranking = await rankSegments(app, older, query);
      workerUsd += ranking.costUsd ?? 0;
      const rest = segmentsToMerge(
        older,
        ranking.scores,
        budgetTokens * KEPT_SEGMENTS_BUDGET_RATIO - segmentTokens(alwaysKept),
      );
      if (rest.length === 0) return finish("written");
      const result = await observe(
        CONSOLIDATION_SYSTEM,
        consolidationUser(rest.map(({ observations }) => observations)),
        mergedOutputTokens(segmentTokens(rest)),
      );
      if (!result) return finish("failed");
      await store(modelId, result, {
        firstSeq: rest[0]!.firstSeq,
        lastSeq: rest.at(-1)!.lastSeq,
        generation:
          Math.max(...segments.map(({ generation }) => generation)) + 1,
        replaces: rest.map(({ seq }) => seq),
      });
      merged = rest.length;
      return finish("written");
    },

    async replacement({ contextWindowTokens, modelId, threadId }) {
      if (!(await threadOptedIn(app, threadId))) return undefined;
      const { entries, historyVersion, segments } = await readThread(
        app,
        threadId,
        modelId,
      );
      const budgetTokens = windowTokens(
        modelId,
        contextWindowTokens,
        DISTILLED_CONTEXT_RATIO,
      );
      let end = 0;
      let throughSeq = -1;
      let coveredSeq: number | undefined;
      let rawTokens = 0;
      for (const [index, { lastSeq, summarySeq }] of segments.entries()) {
        if (segmentTokens(segments.slice(0, index + 1)) > budgetTokens) break;
        throughSeq = Math.max(throughSeq, lastSeq);
        const next = segments[index + 1];
        const at = entries.map(({ seq }) => seq).lastIndexOf(throughSeq);
        if (
          at < 0 ||
          summarySeq !== undefined ||
          (next && next.firstSeq <= throughSeq)
        ) {
          continue;
        }
        const tailTokens = totalTokens(entries.slice(at + 1));
        if (tailTokens < RAW_TAIL_TOKENS) break;
        end = index + 1;
        coveredSeq = throughSeq;
        rawTokens = tailTokens;
      }
      if (coveredSeq === undefined) return undefined;
      const distilled = segments.slice(0, end);
      return {
        coveredSeq,
        historyVersion,
        spanAttributes: {
          "app.distillation.replacement.distilled_tokens":
            segmentTokens(distilled),
          "app.distillation.replacement.raw_tokens": rawTokens,
          "app.distillation.replacement.segments_kept": distilled.filter(
            ({ generation, summarySeq }) =>
              generation === 0 && summarySeq === undefined,
          ).length,
          "app.distillation.replacement.segments_merged": distilled.flatMap(
            ({ replaces = [] }) => replaces,
          ).length,
        },
        summary: distilled.map(({ observations }) => observations).join("\n\n"),
      };
    },
  };
}
