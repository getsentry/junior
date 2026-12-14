import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { EndedTurn } from "@/threads/turn-update";
import type { ThreadExecutionStatus } from "@/threads/store";
import { juniorThreadEvents, juniorTurnInbox, juniorTurns } from "@/db/schema";
import type { TurnState } from "@/db/schema/turns";

export interface ThreadStatusColumns {
  conversationId: AnyPgColumn;
  executionStatus: AnyPgColumn;
}

const ACTIVE_EXECUTION_STATUSES = [
  "pending",
  "running",
  "paused",
  "awaiting_resume",
];

export function mainExecutionIsActiveSql(
  conversation: Pick<ThreadStatusColumns, "executionStatus">,
): SQL<boolean> {
  return sql<boolean>`${conversation.executionStatus} in (${sql.raw(
    ACTIVE_EXECUTION_STATUSES.map((status) => `'${status}'`).join(", "),
  )})`;
}

function coreTurnInStateSql(
  conversation: Pick<ThreadStatusColumns, "conversationId">,
  states: TurnState[],
): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${juniorTurns} where ${and(
    eq(juniorTurns.conversationId, conversation.conversationId),
    inArray(juniorTurns.state, states),
  )})`;
}

export function coreInputWaitsWhere(
  conversationId: AnyPgColumn | string,
): SQL | undefined {
  return and(
    eq(juniorTurnInbox.conversationId, conversationId),
    isNull(juniorTurnInbox.turnId),
    isNull(juniorTurnInbox.droppedAt),
  );
}

function coreInputWaitsSql(
  conversation: Pick<ThreadStatusColumns, "conversationId">,
): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${juniorTurnInbox} where ${coreInputWaitsWhere(conversation.conversationId)})`;
}

export function threadIsActiveSql(
  conversation: ThreadStatusColumns,
): SQL<boolean> {
  return sql<boolean>`(${mainExecutionIsActiveSql(conversation)} or ${coreTurnInStateSql(conversation, ["queued", "running"])} or ${coreInputWaitsSql(conversation)})`;
}

export function threadExecutionStatusSql(
  conversation: ThreadStatusColumns,
): SQL<ThreadExecutionStatus> {
  return sql<ThreadExecutionStatus>`case
    when ${mainExecutionIsActiveSql(conversation)} then ${conversation.executionStatus}
    when ${coreTurnInStateSql(conversation, ["running"])} then 'running'
    when ${coreTurnInStateSql(conversation, ["queued"])} then 'pending'
    when ${coreInputWaitsSql(conversation)} then 'pending'
    else ${conversation.executionStatus}
  end`;
}

export function executionIsActive(executionStatus: string): boolean {
  return ACTIVE_EXECUTION_STATUSES.includes(executionStatus);
}

export function threadLastTurnOutcomeSql(
  conversation: Pick<ThreadStatusColumns, "conversationId">,
): SQL<EndedTurn["outcome"] | "failed" | null> {
  return sql<
    EndedTurn["outcome"] | "failed" | null
  >`(select case when ${juniorThreadEvents.type} = 'turn_failed' then 'failed' else ${juniorThreadEvents.payload}->>'outcome' end from ${juniorThreadEvents} where ${and(
    eq(juniorThreadEvents.conversationId, conversation.conversationId),
    inArray(juniorThreadEvents.type, ["turn_completed", "turn_failed"]),
  )} and coalesce(${juniorThreadEvents.payload}->>'outcome', '') <> 'cancelled' order by ${juniorThreadEvents.seq} desc limit 1)`;
}
