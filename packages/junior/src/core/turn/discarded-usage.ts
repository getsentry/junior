// Reads a Turn's discarded usage: the model replies that it paid for but did
// not keep, such as a stale final reply or a failed request.
import { eq, type SQL } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurns } from "@/db/schema/turns";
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

/** Reads the discarded usage of the Turn that `where` selects. */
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
