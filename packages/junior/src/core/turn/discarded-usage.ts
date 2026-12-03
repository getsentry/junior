// A Turn's discarded usage: the model replies that it paid for but did not
// keep, such as a stale final reply or a failed request.
import { eq, type SQL } from "drizzle-orm";
import {
  addAgentTurnUsage,
  agentTurnCostUsd,
  type AgentTurnUsage,
} from "@/chat/usage";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurns } from "@/db/schema";
import { usdToMicroUsd } from "@/db/micro-usd";
import { usageTokensSchema, type UsageTokens } from "@/usage-schema";

/** The usage of the model replies that a Turn paid for but did not keep. */
export type DiscardedUsage = { costMicroUsd: number; tokens?: UsageTokens };

/** Reads a Turn's discarded usage. Undefined when the Turn does not exist. */
export async function findDiscardedUsage(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<DiscardedUsage | undefined> {
  return selectDiscardedUsage({ executor }, eq(juniorTurns.id, turnId));
}

async function selectDiscardedUsage(
  { executor }: Pick<EngineContext, "executor">,
  where: SQL | undefined,
): Promise<DiscardedUsage | undefined> {
  const [turn] = await executor
    .db()
    .select({
      costMicroUsd: juniorTurns.discardedCostMicroUsd,
      tokens: juniorTurns.discardedTokens,
    })
    .from(juniorTurns)
    .where(where);
  if (!turn) {
    return undefined;
  }
  return turn.tokens === null
    ? { costMicroUsd: turn.costMicroUsd }
    : {
        costMicroUsd: turn.costMicroUsd,
        tokens: usageTokensSchema.parse(turn.tokens),
      };
}

/**
 * The columns that add `usage` to the Turn's discarded usage, for the update
 * under `fence`, the lease, that releases or ends the Turn. Only the lease
 * holder writes them, so it can read and add here instead of in SQL.
 */
export async function discardedUsageUpdate(
  { executor }: Pick<EngineContext, "executor">,
  fence: SQL | undefined,
  usage: AgentTurnUsage | undefined,
): Promise<{ discardedCostMicroUsd?: number; discardedTokens?: UsageTokens }> {
  const current = usage
    ? await selectDiscardedUsage({ executor }, fence)
    : undefined;
  if (!current) {
    return {};
  }
  const { cost: _, ...tokens } = addAgentTurnUsage(current.tokens, usage) ?? {};
  return {
    discardedCostMicroUsd:
      current.costMicroUsd + usdToMicroUsd(agentTurnCostUsd(usage) ?? 0),
    discardedTokens: tokens,
  };
}
