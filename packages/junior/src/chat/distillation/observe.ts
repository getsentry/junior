import * as z from "zod";
import type { BaseContext } from "@/base-context";
import type {
  HistorySummaryHooks,
  SummaryHistory,
} from "@/chat/core-hooks/core-registration";
import { loadDistilledCompactions } from "@/chat/compaction/background-compaction";
import {
  expectedCalls,
  priceReplacement,
  replacementPays,
  workerMicroUsd,
} from "@/chat/compaction/replacement-price";
import { logWarn, setSpanAttributes } from "@/chat/logging";
import { createPluginModel } from "@/chat/plugin-hooks/model";
import { usdToMicroUsd } from "@/db/micro-usd";
import type { ThreadsContext } from "@/threads/context";
import {
  entriesAfter,
  pendingSegments,
  RAW_LIMIT_TOKENS,
  RAW_TAIL_TOKENS,
  renderSegment,
  replacementSummaryEntry,
  SEGMENT_TOKENS,
  sourceEntries,
  totalTokens,
  type SourceEntry,
} from "./history";
import { threadOptedIn } from "./preference";
import {
  CONSOLIDATION_SYSTEM,
  consolidationUser,
  DISTILLATION_SYSTEM,
  distillationUser,
} from "./prompt";

export const DISTILLATION_REGISTRATION_NAME = "distillation";
const MAX_OUTPUT_TOKENS = 4_096;
const MAX_OBSERVATION_CHARS = 20_000;
const OBSERVATION_TOKENS_PER_SEGMENT = 2_048;
const CONSOLIDATE_ABOVE_CHARS = 12_000;

const observerOutputSchema = z
  .object({
    observations: z.string().min(1).describe("One dated observation per line."),
  })
  .strict();

type ObserverApp = Pick<BaseContext, "config" | "sql"> &
  Pick<ThreadsContext, "stores">;

type Observations = { coveredSeq: number; summary: string };

type ObserveOutcome =
  | "written"
  | "unchanged"
  | "not_covered"
  | "too_long"
  | "failed";

export function historySummary(app: ObserverApp): HistorySummaryHooks {
  return {
    async pays(history, turnModelCalls) {
      if (!(await threadOptedIn(app, history.threadId))) return false;
      const { coveredSeq, entries, segments } = await readHistory(app, history);
      return (
        coveredSeq !== undefined &&
        segments.length > 0 &&
        observerPays(app, {
          modelId: history.modelId,
          historyTokens: totalTokens(entries),
          calls: expectedCalls(turnModelCalls),
        })
      );
    },
    async summarize(history, signal) {
      if (!(await threadOptedIn(app, history.threadId))) return undefined;
      const { coveredSeq, entries, prepared, priorSummary, segments } =
        await readHistory(app, history);
      setSpanAttributes({
        "app.distillation.history_tokens": totalTokens(entries),
        "app.distillation.pending_segments": segments.length,
      });
      const finish = (
        outcome: ObserveOutcome,
        costUsd: number,
        ready?: Observations,
      ) => {
        setSpanAttributes({
          "app.distillation.outcome": outcome,
          "app.distillation.worker_cost_micro_usd": usdToMicroUsd(costUsd),
        });
        return { costUsd, ...(ready && { ready }) };
      };
      if (coveredSeq === undefined) return finish("not_covered", 0);
      if (prepared && segments.length === 0) {
        return finish("unchanged", 0, {
          coveredSeq,
          summary: prepared.summary,
        });
      }
      const { costUsd, observations } = await observeSegments(
        app,
        segments,
        priorSummary,
        signal,
      );
      if (observations === undefined) return finish("failed", costUsd);
      setSpanAttributes({
        "app.distillation.observations_written": segments.length,
        "app.distillation.observations_chars": observations.length,
      });
      return observations.length > MAX_OBSERVATION_CHARS
        ? finish("too_long", costUsd)
        : finish("written", costUsd, { coveredSeq, summary: observations });
    },
  };
}

async function readHistory(app: ObserverApp, history: SummaryHistory) {
  const entries = sourceEntries(history);
  const prepared = (await loadDistilledCompactions(app, history.threadId)).at(
    -1,
  );
  const replacement = replacementSummaryEntry(entries, history.replacementSeq);
  const unread = prepared
    ? entriesAfter(entries, prepared.coveredSeq)
    : entries.slice((replacement?.index ?? -1) + 1);
  const segments = pendingSegments(unread);
  const lastSeq = segments.at(-1)?.at(-1)?.seq ?? prepared?.coveredSeq;
  const covers =
    totalTokens(entriesAfter(entries, lastSeq)) <= RAW_LIMIT_TOKENS;
  return {
    coveredSeq: covers ? lastSeq : undefined,
    entries,
    prepared,
    priorSummary:
      prepared?.summary ??
      (replacement && (history.replacementSummary ?? replacement.text)),
    segments,
  };
}

function observerPays(
  app: Pick<BaseContext, "config">,
  args: { modelId: string; historyTokens: number; calls: number },
): boolean {
  const removedTokens = Math.max(0, args.historyTokens - RAW_TAIL_TOKENS);
  const outputTokens =
    Math.ceil(removedTokens / SEGMENT_TOKENS) * OBSERVATION_TOKENS_PER_SEGMENT;
  const price = priceReplacement({
    modelId: args.modelId,
    rawTokens: args.historyTokens,
    replacementTokens: args.historyTokens - removedTokens + outputTokens,
    expectedCalls: args.calls,
    rawCacheWarm: true,
    workerMicroUsd: workerMicroUsd({
      modelId: app.config.bot.fastModelId,
      inputTokens: removedTokens,
      outputTokens,
    }),
  });
  setSpanAttributes({
    "app.distillation.expected_calls": args.calls,
    "app.distillation.estimated_savings_ratio": price?.savingsRatio,
  });
  return replacementPays(price);
}

async function observeSegments(
  app: Pick<BaseContext, "config">,
  segments: readonly SourceEntry[][],
  previous: string | undefined,
  signal: AbortSignal,
): Promise<{ costUsd: number; observations?: string }> {
  const model = createPluginModel(
    app.config,
    DISTILLATION_REGISTRATION_NAME,
    {},
    { signal },
  );
  let costUsd = 0;
  const complete = async (system: string, prompt: string) => {
    const result = await model.completeObject({
      system,
      prompt,
      schema: observerOutputSchema,
      maxTokens: MAX_OUTPUT_TOKENS,
    });
    costUsd += result.costUsd ?? 0;
    return result.object.observations.trim();
  };
  try {
    const added: string[] = [];
    /* oxlint-disable no-await-in-loop -- Each segment reads the observations of the one before it. */
    for (const segment of segments) {
      const prior = added.at(-1) ?? previous;
      added.push(
        await complete(
          DISTILLATION_SYSTEM,
          distillationUser({
            date: new Date(segment[0]!.message.timestamp)
              .toISOString()
              .slice(0, 10),
            messages: renderSegment(segment),
            ...(prior ? { priorObservations: prior } : undefined),
          }),
        ),
      );
    }
    /* oxlint-enable no-await-in-loop */
    const joined = [previous, ...added]
      .filter((text) => text !== undefined)
      .join("\n");
    const observations =
      joined.length > CONSOLIDATE_ABOVE_CHARS
        ? await complete(
            CONSOLIDATION_SYSTEM,
            consolidationUser({
              segments: added,
              ...(previous ? { previousMeta: previous } : undefined),
            }),
          )
        : joined;
    return { costUsd, observations };
  } catch (error) {
    logWarn("context_distillation.failed", {
      "error.type": error instanceof Error ? error.name : typeof error,
    });
    return { costUsd };
  }
}
