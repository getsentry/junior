// The state changes of a waiting Turn. commitStep in `state.ts` makes a Turn
// wait, and these functions queue it again or end it. Core compares the wait
// reasons only for equality.
import { and, eq, inArray, lte, ne, sql, type SQL } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { dropUnreadInputs } from "@/core/turn/inbox";
import {
  endTurns,
  SUPERSEDED_END,
  TURN_PRIORITY,
  type TurnLease,
} from "@/core/turn/state";
import type { TurnWait } from "@/core/turn/step";
import { juniorTurns } from "@/db/schema/turns";

/**
 * The wait's reasons that the host cleared while the step ran, so the Turn
 * queues with them instead of waiting. `fence` matches the Turn's lease.
 */
export async function waitCleared(
  { executor }: Pick<EngineContext, "executor">,
  fence: SQL | undefined,
  wait: TurnWait,
): Promise<string[]> {
  const [row] = await executor
    .db()
    .select({ cleared: juniorTurns.clearedWaitReasons })
    .from(juniorTurns)
    .where(fence);
  const cleared = new Set(row?.cleared ?? []);
  return wait.reasons.filter((reason) => cleared.has(reason));
}

// True for a Turn that waits on any of `reasons`. Core compares the reasons
// only for equality.
function waitsOnAny(reasons: string[]): SQL {
  return and(
    eq(juniorTurns.state, "waiting"),
    sql`${juniorTurns.waitReasons} ?| array[${sql.join(
      reasons.map((reason) => sql`${reason}`),
      sql`, `,
    )}]::text[]`,
  )!;
}

/**
 * The newest Turn to wait on a reason wins: ends each older Turn of the
 * Conversation that waits on one of its reasons, drops their unread inputs,
 * and returns their ids.
 */
export async function cancelOlderWaits(
  { executor }: Pick<EngineContext, "executor">,
  turn: TurnLease & { conversationId: string },
  wait: TurnWait,
): Promise<string[]> {
  return await cancelWaits(
    { executor },
    and(
      eq(juniorTurns.conversationId, turn.conversationId),
      ne(juniorTurns.id, turn.turnId),
      waitsOnAny(wait.reasons),
    ),
  );
}

/**
 * Ends the waiting Turns that `where` matches as superseded, drops their
 * unread inputs, and returns their ids. Call it under the Conversation lock.
 */
export async function cancelWaits(
  { executor }: Pick<EngineContext, "executor">,
  where: SQL | undefined,
): Promise<string[]> {
  const ended = await endTurns(
    { executor },
    and(where, eq(juniorTurns.state, "waiting")),
    SUPERSEDED_END,
    {
      waitReasons: null,
      waitUntil: null,
      waitKind: null,
      leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1`,
    },
    [],
  );
  await dropUnreadInputs({ executor }, ended);
  return ended;
}

/**
 * Queues the waiting Turns of a Conversation, or one Turn of it, that wait on
 * `reason` again, behind the Turns that came while they waited. Also records
 * `reason` on its queued and running Turns until their next commit, so a step
 * in flight does not wait on it. Call it under the Conversation lock. True
 * when a Turn queued.
 */
export async function clearWaitReason(
  { executor }: Pick<EngineContext, "executor">,
  of: { conversationId: string; turnId?: string },
  reason: string,
): Promise<boolean> {
  const ofTurn = and(
    eq(juniorTurns.conversationId, of.conversationId),
    of.turnId ? eq(juniorTurns.id, of.turnId) : undefined,
  );
  await executor
    .db()
    .update(juniorTurns)
    .set({
      clearedWaitReasons: sql`coalesce(${juniorTurns.clearedWaitReasons}, '[]'::jsonb) || jsonb_build_array(${reason}::text)`,
    })
    .where(and(ofTurn, inArray(juniorTurns.state, ["queued", "running"])));
  return (
    (await resumeTurns({ executor }, and(ofTurn, waitsOnAny([reason])), [
      reason,
    ])) > 0
  );
}

/**
 * Queues the waiting Turns that `where` matches again, behind the Turns that
 * came while they waited, with the wait reasons that `cleared`. An input
 * that joins a Turn clears none, and the empty list still marks the Turn as
 * resumed. Call it under the Conversation lock. Returns how many it queued.
 */
export async function resumeTurns(
  { executor }: Pick<EngineContext, "executor">,
  where: SQL | undefined,
  cleared?: string[],
): Promise<number> {
  const rows = await executor
    .db()
    .update(juniorTurns)
    .set({
      state: "queued",
      priority: TURN_PRIORITY.resumed,
      waitReasons: null,
      waitUntil: null,
      waitKind: null,
      resumedWaitReasons: cleared ?? [],
      updatedAt: sql`now()`,
    })
    .where(and(where, eq(juniorTurns.state, "waiting")))
    .returning({ id: juniorTurns.id });
  return rows.length;
}

/** A waiting Turn past its `wait_until`, of one Conversation if set. */
export function waitExpired(conversationId?: string): SQL {
  return and(
    conversationId ? eq(juniorTurns.conversationId, conversationId) : undefined,
    eq(juniorTurns.state, "waiting"),
    lte(juniorTurns.waitUntil, sql`now()`),
  )!;
}

/**
 * Ends the expired waits of a Conversation as `cancelled` with
 * `wait_expired`, drops their unread inputs, and returns their ids. Call it
 * under the Conversation lock.
 */
export async function endExpiredWaits(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<string[]> {
  const ended = await endTurns(
    { executor },
    waitExpired(conversationId),
    { state: "cancelled", endReason: "wait_expired" },
    {
      waitReasons: null,
      waitUntil: null,
      waitKind: null,
      leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1`,
    },
    [],
  );
  await dropUnreadInputs({ executor }, ended);
  return ended;
}
