// A stop's end of a Conversation's open Turns, whatever their state.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { runOrder } from "@/core/turn/run-order";
import { endTurns, LEASE_ENDED } from "@/core/turn/state";
import { juniorTurns } from "@/db/schema/turns";

/**
 * Finds every queued, running and waiting Turn of a Conversation, in run
 * order, for a stop to cancel.
 */
export async function findStoppableTurnIds(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<string[]> {
  const open = await executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        inArray(juniorTurns.state, ["queued", "running", "waiting"]),
      ),
    )
    .orderBy(...runOrder);
  return open.map(({ id }) => id);
}

/**
 * Cancels the Turns that `findStoppableTurnIds` found, with no lease. Call
 * both under the Conversation lock, as `stopTurns` does. Moving each
 * `lease_epoch` keeps a running step from committing. `handedBack` names the
 * inputs that the stop returns to wait.
 */
export async function cancelTurns(
  { executor }: Pick<EngineContext, "executor">,
  turnIds: readonly string[],
  handedBack: readonly string[],
): Promise<void> {
  if (turnIds.length === 0) {
    return;
  }
  await endTurns(
    { executor },
    inArray(juniorTurns.id, [...turnIds]),
    { state: "cancelled" },
    {
      leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1`,
      ...LEASE_ENDED,
      waitReasons: null,
      waitUntil: null,
      waitKind: null,
    },
    handedBack,
  );
}

/**
 * Whether a stop cancelled the Turn: `cancelTurns` ends it with no reason,
 * unlike every other cancel, such as a supersede.
 */
export async function isStopCancelled(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<boolean> {
  const [turn] = await executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.id, turnId),
        eq(juniorTurns.state, "cancelled"),
        isNull(juniorTurns.endReason),
      ),
    );
  return turn !== undefined;
}
