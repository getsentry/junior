import { setSpanAttributes } from "@/chat/logging";
import { getAgentContextCompactionTriggerTokens } from "@/chat/pi/context-budget";
import { usdToMicroUsd } from "@/db/micro-usd";
import { loadThreadProjection } from "@/threads/projection";
import {
  historySummaryHooks,
  loadLatestBackgroundCompaction,
  loadPreparedCompactions,
} from "./background-compaction";
import {
  estimateSourceTokens,
  type ActiveContextCompactionArgs,
} from "./context-compaction";
import type {
  CompactContextResult,
  CompactionWrite,
} from "./context-compaction-plan";
import { applyPreparedSummary } from "./context-compaction-swap";
import { withCompactionSpan } from "./context-compaction-telemetry";
import {
  expectedCalls,
  priceReplacement,
  replacementPays,
} from "./replacement-price";

export async function compactAtTurnStart(
  args: ActiveContextCompactionArgs,
  previousTurn: { modelCalls: number; modelId: string | undefined },
  write: CompactionWrite,
): Promise<CompactContextResult> {
  const { app, modelId, threadId } = args;
  if (!historySummaryHooks(app)) return { compacted: false };
  const latest = await loadLatestBackgroundCompaction(app, threadId);
  const prepared = latest?.event.data;
  if (
    !latest ||
    prepared?.type !== "compaction_prepared" ||
    prepared.outcome !== "ready" ||
    prepared.coveredSeq === undefined ||
    prepared.historyVersion !== latest.historyVersion
  ) {
    return { compacted: false };
  }
  const { historyVersion } = latest;
  return await withCompactionSpan(args.mode, "swap", async () => {
    const [projection, preparations] = await Promise.all([
      loadThreadProjection(app, { threadId }),
      loadPreparedCompactions(app, threadId, historyVersion),
    ]);
    const rawTokens = estimateSourceTokens(args);
    const calls = expectedCalls(previousTurn.modelCalls);
    const rawCacheWarm = previousTurn.modelId === modelId;
    const preparationMicroUsd = usdToMicroUsd(
      preparations.reduce(
        (sum, data) =>
          data.outcome === "ready" && data.coveredSeq !== undefined
            ? sum + (data.costUsd ?? 0)
            : sum,
        0,
      ),
    );
    return await applyPreparedSummary(
      args,
      prepared,
      {
        estimatedTokens: rawTokens,
        historyVersion,
        projection,
        shouldReplace: (replacementTokens) => {
          const price = priceReplacement({
            modelId,
            rawTokens,
            replacementTokens,
            expectedCalls: calls,
            rawCacheWarm,
            workerMicroUsd: preparationMicroUsd,
          });
          setSpanAttributes({
            "app.distillation.expected_calls": calls,
            "app.distillation.raw_cache_warm": rawCacheWarm,
            "app.distillation.worker_cost_micro_usd": preparationMicroUsd,
            ...(price && {
              "app.distillation.raw_cost_micro_usd": Math.round(
                price.rawMicroUsd,
              ),
              "app.distillation.replacement_cost_micro_usd": Math.round(
                price.replacementMicroUsd,
              ),
            }),
          });
          return replacementPays(price);
        },
        triggerTokens: getAgentContextCompactionTriggerTokens(
          modelId,
          args.contextWindowTokens,
        ),
      },
      write,
    );
  });
}
