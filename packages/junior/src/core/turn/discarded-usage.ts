import { eq, type SQL } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurns } from "@/db/schema/turns";
import { usageTokensSchema, type UsageTokens } from "@/usage-schema";

export type DiscardedUsage = { costMicroUsd: number; tokens?: UsageTokens };

export async function findDiscardedUsage(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<DiscardedUsage | undefined> {
  return selectDiscardedUsage({ executor }, eq(juniorTurns.id, turnId));
}

export async function selectDiscardedUsage(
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
