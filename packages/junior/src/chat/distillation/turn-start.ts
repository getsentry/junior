import type {
  TurnStartSummaryOffer,
  TurnStartSummaryHookContext,
} from "@sentry/junior-plugin-api";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { setSpanAttributes } from "@/chat/logging";
import { getAgentContextCompactionTriggerTokens } from "@/chat/pi/context-budget";
import { loadAgentHistory, type AgentHistoryEntry } from "@/core/history/read";
import { expectedCalls, priceReplacement, replacementPays } from "./economics";
import { lastModelId, loadObservations, turnModelCalls } from "./events";
import { RAW_LIMIT_TOKENS, sourceEntries } from "./history";
import { threadOptedIn } from "./preference";

function previousTurnId(
  entries: readonly AgentHistoryEntry[],
  turnId: string | undefined,
): string | undefined {
  for (let index = entries.length - 1; index >= 0; index -= 1) {
    const entryTurnId = entries[index]!.turnId;
    if (entryTurnId !== undefined && entryTurnId !== turnId) {
      return entryTurnId;
    }
  }
  return undefined;
}

export async function distillationTurnStartSummary(
  app: Pick<BaseContext, "config" | "sql"> & Pick<ThreadsContext, "stores">,
  ctx: Pick<TurnStartSummaryHookContext, "modelId" | "threadId" | "turnId">,
): Promise<TurnStartSummaryOffer | undefined> {
  if (!(await threadOptedIn(app, ctx.threadId))) {
    return undefined;
  }
  setSpanAttributes({ "app.distillation.opted_in": true });
  const history = await loadAgentHistory(
    { executor: app.sql },
    ctx.threadId,
    new Set(),
  );
  const recorded = await loadObservations(
    app,
    ctx.threadId,
    history.historyVersion,
  );
  const previous = previousTurnId(history.entries, ctx.turnId);
  if (ctx.turnId === undefined) {
    const rawTokens = sourceEntries(
      history.entries,
      previous,
      recorded?.throughSeq ?? -1,
      ctx.modelId,
    ).reduce((sum, entry) => sum + entry.tokens, 0);
    if (!recorded || rawTokens > RAW_LIMIT_TOKENS) return "pending";
  }
  if (!recorded) {
    return undefined;
  }
  const calls = expectedCalls(
    previous ? turnModelCalls(history.entries, previous) : 0,
  );
  const rawCacheWarm = lastModelId(history.entries) === ctx.modelId;
  const triggerTokens = getAgentContextCompactionTriggerTokens(
    ctx.modelId,
    app.config.bot.contextWindowTokens,
  );
  return {
    throughSeq: recorded.throughSeq,
    summary: recorded.observations,
    shouldReplace({ historyTokens, replacementTokens }) {
      const price = priceReplacement({
        modelId: ctx.modelId,
        rawTokens: historyTokens,
        replacementTokens,
        expectedCalls: calls,
        rawCacheWarm,
        workerMicroUsd: recorded.workerCostMicroUsd,
      });
      const replaced = replacementPays(price) || historyTokens >= triggerTokens;
      setSpanAttributes({
        "app.distillation.replaced": replaced,
        "app.distillation.tokens_before": historyTokens,
        "app.distillation.tokens_after": replacementTokens,
        "app.distillation.expected_calls": calls,
        "app.distillation.raw_cache_warm": rawCacheWarm,
        "app.distillation.worker_cost_micro_usd": recorded.workerCostMicroUsd,
        ...(price
          ? {
              "app.distillation.raw_cost_micro_usd": Math.round(
                price.rawMicroUsd,
              ),
              "app.distillation.replacement_cost_micro_usd": Math.round(
                price.replacementMicroUsd,
              ),
              "app.distillation.savings_ratio": price.savingsRatio,
            }
          : undefined),
      });
      return replaced;
    },
  };
}
