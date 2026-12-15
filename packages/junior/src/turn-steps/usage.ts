import type { PiMessage } from "@/core/model/pi-messages";
import {
  addAgentTurnUsage,
  agentTurnCostUsd,
  type AgentTurnUsage,
  extractGenAiUsageSummary,
} from "@/usage";
import type { EngineContext } from "@/core/engine-context";
import { findDiscardedUsage } from "@/core/turn/discarded-usage";
import { microUsdToUsd } from "@/db/micro-usd";

export async function turnUsage(
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
  history: readonly PiMessage[],
): Promise<AgentTurnUsage> {
  const kept = extractGenAiUsageSummary(
    ...history.filter((message) => message.role === "assistant"),
  );
  const discarded = await findDiscardedUsage(ctx, turnId);
  const { cost: _, ...tokens } =
    addAgentTurnUsage(kept, discarded?.tokens) ?? {};
  const keptCostUsd = agentTurnCostUsd(kept);
  if (keptCostUsd === undefined && !discarded?.costMicroUsd) {
    return tokens;
  }
  return {
    ...tokens,
    cost: {
      total: (keptCostUsd ?? 0) + microUsdToUsd(discarded?.costMicroUsd ?? 0),
    },
  };
}
