import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { EndedTurn } from "@/threads/turn-update";
import type { ThreadExecutionStatus } from "@/threads/store";
import {
  juniorThreadEvents,
  juniorThreads,
  juniorTurnInbox,
  juniorTurns,
} from "@/db/schema";
import type { TurnState } from "@/db/schema/turns";
import type { JuniorDatabase } from "@/db/db";

export interface ThreadStatusColumns {
  threadId: AnyPgColumn;
  passiveHeldAt: AnyPgColumn;
}

const ACTIVE_EXECUTION_STATUSES = ["pending", "running", "paused"];

export const PASSIVE_HELD_TTL_MS = 24 * 60 * 60 * 1000;

export function passiveHeldSql(
  thread: Pick<ThreadStatusColumns, "passiveHeldAt">,
): SQL<boolean> {
  return sql<boolean>`coalesce(${thread.passiveHeldAt} > now() - (${PASSIVE_HELD_TTL_MS} * interval '1 millisecond'), false)`;
}

function coreTurnInStateSql(
  thread: Pick<ThreadStatusColumns, "threadId">,
  states: TurnState[],
): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${juniorTurns} where ${and(
    eq(juniorTurns.threadId, thread.threadId),
    inArray(juniorTurns.state, states),
  )})`;
}

export function coreInputWaitsWhere(
  threadId: AnyPgColumn | string,
): SQL | undefined {
  return and(
    eq(juniorTurnInbox.threadId, threadId),
    isNull(juniorTurnInbox.turnId),
    isNull(juniorTurnInbox.droppedAt),
  );
}

function coreInputWaitsSql(
  thread: Pick<ThreadStatusColumns, "threadId">,
): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${juniorTurnInbox} where ${coreInputWaitsWhere(thread.threadId)})`;
}

export function threadIsActiveSql(thread: ThreadStatusColumns): SQL<boolean> {
  return sql<boolean>`(${coreTurnInStateSql(thread, ["queued", "running"])} or ${coreInputWaitsSql(thread)} or ${passiveHeldSql(thread)})`;
}

export function threadExecutionStatusSql(
  thread: ThreadStatusColumns,
): SQL<ThreadExecutionStatus> {
  return sql<ThreadExecutionStatus>`case
    when ${coreTurnInStateSql(thread, ["running"])} then 'running'
    when ${coreTurnInStateSql(thread, ["queued"])} then 'pending'
    when ${coreInputWaitsSql(thread)} then 'pending'
    when ${passiveHeldSql(thread)} then 'pending'
    else 'idle'
  end`;
}

export function executionIsActive(executionStatus: string): boolean {
  return ACTIVE_EXECUTION_STATUSES.includes(executionStatus);
}

export function threadLastTurnOutcomeSql(
  thread: Pick<ThreadStatusColumns, "threadId">,
): SQL<EndedTurn["outcome"] | "failed" | null> {
  return sql<
    EndedTurn["outcome"] | "failed" | null
  >`(select case when ${juniorThreadEvents.type} = 'turn_failed' then 'failed' else ${juniorThreadEvents.payload}->>'outcome' end from ${juniorThreadEvents} where ${and(
    eq(juniorThreadEvents.threadId, thread.threadId),
    inArray(juniorThreadEvents.type, ["turn_completed", "turn_failed"]),
  )} and coalesce(${juniorThreadEvents.payload}->>'outcome', '') <> 'cancelled' order by ${juniorThreadEvents.seq} desc limit 1)`;
}

export async function threadWorkOpen(
  db: JuniorDatabase,
  threadId: string,
): Promise<boolean> {
  const [openTurn] = await db
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.threadId, threadId),
        inArray(juniorTurns.state, ["queued", "running", "waiting"]),
      ),
    )
    .limit(1);
  if (openTurn) return true;
  const [waiting] = await db
    .select({ id: juniorTurnInbox.id })
    .from(juniorTurnInbox)
    .where(coreInputWaitsWhere(threadId))
    .limit(1);
  return waiting !== undefined;
}

export function threadExecutionUpdatedAtSql(
  thread: Pick<typeof juniorThreads, "lastActivityAt" | "stoppedAt">,
): SQL<Date> {
  return sql<Date>`greatest(${thread.lastActivityAt}, ${thread.stoppedAt})`.mapWith(
    thread.lastActivityAt,
  );
}
