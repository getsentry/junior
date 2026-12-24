import * as z from "zod";
import type { BaseContext } from "@/base-context";
import type { HistoryDistillationHooks } from "@/chat/core-hooks/core-registration";
import { logWarn, setSpanAttributes } from "@/chat/logging";
import { getModelContextBudget } from "@/chat/pi/context-budget";
import { estimateModelTextTokens } from "@/chat/pi/token-estimate";
import { createPluginModel } from "@/chat/plugin-hooks/model";
import { usdToMicroUsd } from "@/db/micro-usd";
import { compactionDetailsSchema } from "@/threads/compaction-event";
import type { ThreadsContext } from "@/threads/context";
import type { ThreadEvent } from "@/threads/history";
import { projectThreadEvents } from "@/threads/pi-messages";
import {
  entriesAfterSummary,
  pendingSegments,
  renderSegment,
  sourceEntries,
  summaryEntry,
  totalTokens,
  unreadEntries,
  type SourceEntry,
} from "./history";
import { threadOptedIn } from "./preference";
import {
  CONSOLIDATION_SYSTEM,
  consolidationUser,
  DISTILLATION_SYSTEM,
  distillationUser,
} from "./prompt";
import {
  currentSegments,
  DISTILLATION_REGISTRATION_NAME,
  loadSegments,
  type NewSegment,
  type Segment,
  storeSegment,
} from "./segments";

const RAW_TAIL_TOKENS = 20_000;
const MAX_UNREAD_TOKENS = 30_000;
const DISTILLED_CONTEXT_RATIO = 0.25;
const NEWEST_SEGMENTS_KEPT = 5;

const observerOutputSchema = z
  .object({
    observations: z.string().min(1).describe("One dated observation per line."),
  })
  .strict();

type ObserverApp = Pick<BaseContext, "config" | "sql"> &
  Pick<ThreadsContext, "stores">;

function segmentOutputTokens(sourceTokens: number): number {
  return Math.min(Math.ceil(10 * Math.sqrt(sourceTokens)), 4_096);
}

function mergedOutputTokens(sourceTokens: number): number {
  return Math.max(1_024, Math.min(Math.ceil(sourceTokens * 0.25), 8_192));
}

function distilledBudgetTokens(
  modelId: string,
  contextWindowTokens: number,
): number {
  return Math.floor(
    getModelContextBudget(modelId, contextWindowTokens).contextWindow *
      DISTILLED_CONTEXT_RATIO,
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
  const segments = currentSegments(stored);
  return {
    entries: entriesAfterSummary(entries, replacementSeq),
    historyVersion: events.at(-1)?.historyVersion ?? 0,
    modelId,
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
    replaces: currentSegments(stored).flatMap(({ lastSeq, seq }) =>
      lastSeq < keptSeq ? [seq] : [],
    ),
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

function segmentsToMerge(
  segments: readonly Segment[],
  budgetTokens: number,
): Segment[] {
  if (segmentTokens(segments) <= budgetTokens) return [];
  const oldest = segments
    .filter(({ summarySeq }) => summarySeq === undefined)
    .slice(0, -NEWEST_SEGMENTS_KEPT);
  return oldest.length > 1 ? oldest : [];
}

export function historyDistillation(
  app: ObserverApp,
): HistoryDistillationHooks {
  return {
    optedIn: async (threadId) => await threadOptedIn(app, threadId),

    async progress({ threadId, replacementSeq, ...history }) {
      if (!(await threadOptedIn(app, threadId))) return undefined;
      const segments = currentSegments(await loadSegments(app, threadId));
      const unread = unreadEntries(
        sourceEntries(history),
        replacementSeq,
        segments,
      );
      return {
        due: pendingSegments(unread).length > 0,
        covers: segments.length > 0 && totalTokens(unread) <= MAX_UNREAD_TOKENS,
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

      const oldest = segmentsToMerge(
        thread.segments,
        distilledBudgetTokens(
          thread.modelId,
          app.config.bot.contextWindowTokens,
        ),
      );
      if (oldest.length > 0) {
        const result = await observe(
          CONSOLIDATION_SYSTEM,
          consolidationUser(oldest.map(({ observations }) => observations)),
          mergedOutputTokens(segmentTokens(oldest)),
        );
        if (!result) return finish("failed");
        await store(thread.modelId, result, {
          firstSeq: oldest[0]!.firstSeq,
          lastSeq: oldest.at(-1)!.lastSeq,
          generation:
            Math.max(...oldest.map(({ generation }) => generation)) + 1,
          replaces: oldest.map(({ seq }) => seq),
        });
        merged = oldest.length;
      }
      return finish("written");
    },

    async replacement({ contextWindowTokens, modelId, threadId }) {
      if (!(await threadOptedIn(app, threadId))) return undefined;
      const { entries, historyVersion, segments } = await readThread(
        app,
        threadId,
        modelId,
      );
      const budgetTokens = distilledBudgetTokens(modelId, contextWindowTokens);
      let end = 0;
      let coveredSeq: number | undefined;
      for (const [index, { lastSeq, summarySeq }] of segments.entries()) {
        if (segmentTokens(segments.slice(0, index + 1)) > budgetTokens) break;
        const at = entries.map(({ seq }) => seq).lastIndexOf(lastSeq);
        if (at < 0 || summarySeq !== undefined) continue;
        if (totalTokens(entries.slice(at + 1)) < RAW_TAIL_TOKENS) break;
        end = index + 1;
        coveredSeq = lastSeq;
      }
      if (coveredSeq === undefined) return undefined;
      return {
        coveredSeq,
        historyVersion,
        summary: segments
          .slice(0, end)
          .map(({ observations }) => observations)
          .join("\n\n"),
      };
    },
  };
}
