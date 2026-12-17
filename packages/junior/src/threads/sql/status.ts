import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { EndedTurn } from "@/threads/turn-update";
import type { ThreadExecutionStatus } from "@/threads/store";
import { juniorThreadEvents, juniorTurnInbox, juniorTurns } from "@/db/schema";
import type { TurnState } from "@/db/schema/turns";
import type { JuniorDatabase } from "@/db/db";

export interface ThreadStatusColumns {
  threadId: AnyPgColumn;
  executionStatus: AnyPgColumn;
}

// TODO(dcramer): Drop awaiting_resume with the store reader's alias for it.
const ACTIVE_EXECUTION_STATUSES = [
  "pending",
  "running",
  "paused",
  "awaiting_resume",
];

export function mainExecutionIsActiveSql(
  thread: Pick<ThreadStatusColumns, "executionStatus">,
): SQL<boolean> {
  return sql<boolean>`${thread.executionStatus} in (${sql.raw(
    ACTIVE_EXECUTION_STATUSES.map((status) => `'${status}'`).join(", "),
  )})`;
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
  return sql<boolean>`(${mainExecutionIsActiveSql(thread)} or ${coreTurnInStateSql(thread, ["queued", "running"])} or ${coreInputWaitsSql(thread)})`;
}

export function threadExecutionStatusSql(
  thread: ThreadStatusColumns,
): SQL<ThreadExecutionStatus> {
  return sql<ThreadExecutionStatus>`case
    when ${mainExecutionIsActiveSql(thread)} then ${thread.executionStatus}
    when ${coreTurnInStateSql(thread, ["running"])} then 'running'
    when ${coreTurnInStateSql(thread, ["queued"])} then 'pending'
    when ${coreInputWaitsSql(thread)} then 'pending'
    else ${thread.executionStatus}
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
