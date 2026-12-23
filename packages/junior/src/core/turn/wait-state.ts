import { and, eq, inArray, lte, ne, sql, type SQL } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { dropUnreadInputs } from "@/core/turn/inbox";
import {
  afterMs,
  endTurns,
  SUPERSEDED_END,
  TURN_PRIORITY,
  type TurnLease,
  // oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
} from "@/core/turn/state";
import type { TurnWait } from "@/core/turn/step";
import { juniorTurns } from "@/db/schema/turns";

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

export function waitsOnAny(reasons: string[]): SQL {
  return and(
    eq(juniorTurns.state, "waiting"),
    sql`${juniorTurns.waitReasons} ?| array[${sql.join(
      reasons.map((reason) => sql`${reason}`),
      sql`, `,
    )}]::text[]`,
  )!;
}

export async function cancelOlderWaits(
  { executor }: Pick<EngineContext, "executor">,
  turn: TurnLease & { threadId: string },
  wait: TurnWait,
): Promise<string[]> {
  return await cancelWaits(
    { executor },
    and(
      eq(juniorTurns.threadId, turn.threadId),
      ne(juniorTurns.id, turn.turnId),
      waitsOnAny(wait.reasons),
    ),
  );
}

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

export async function clearWaitReason(
  { executor }: Pick<EngineContext, "executor">,
  of: { threadId: string; turnId?: string },
  reason: string,
): Promise<boolean> {
  const ofTurn = and(
    eq(juniorTurns.threadId, of.threadId),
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

export async function extendWait(
  { executor }: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
  waitMs: number,
): Promise<void> {
  await executor
    .db()
    .update(juniorTurns)
    .set({
      waitUntil: sql`greatest(nullif(${juniorTurns.waitUntil}, 'infinity'), ${afterMs(waitMs)})`,
    })
    .where(
      and(
        eq(juniorTurns.threadId, turn.threadId),
        eq(juniorTurns.id, turn.turnId),
        eq(juniorTurns.state, "waiting"),
      ),
    );
}

export function waitExpired(threadId?: string): SQL {
  return and(
    threadId ? eq(juniorTurns.threadId, threadId) : undefined,
    eq(juniorTurns.state, "waiting"),
    lte(juniorTurns.waitUntil, sql`now()`),
  )!;
}

export async function endExpiredWaits(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
): Promise<string[]> {
  const ended = await endTurns(
    { executor },
    waitExpired(threadId),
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
