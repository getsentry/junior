import { and, eq, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { EndedTurn } from "@/threads/turn-update";
import type { ThreadExecutionStatus } from "@/threads/store";
import { juniorThreadEvents, juniorTurnInbox, juniorTurns } from "@/db/schema";
import type { TurnState } from "@/db/schema/turns";

/** The `junior_conversations` columns, or an alias's, that status reads. */
export interface ThreadStatusColumns {
  conversationId: AnyPgColumn;
  executionStatus: AnyPgColumn;
}

// Execution is pending, running, or paused for another execution slice.
// TODO(dcramer): Drop awaiting_resume with the store reader's alias for it.
const ACTIVE_EXECUTION_STATUSES = [
  "pending",
  "running",
  "paused",
  "awaiting_resume",
];

/**
 * SQL: main's mailbox runs work for the Conversation. Only main writes
 * `execution_status`, and core's compat for a held Slack thread message
 * (src/chat/ingress/compat__passive-held-status.ts), so only main's own
 * writers read it alone. Readers use `threadIsActiveSql`, which sees
 * both engines.
 */
export function mainExecutionIsActiveSql(
  conversation: Pick<ThreadStatusColumns, "executionStatus">,
): SQL<boolean> {
  return sql<boolean>`${conversation.executionStatus} in (${sql.raw(
    ACTIVE_EXECUTION_STATUSES.map((status) => `'${status}'`).join(", "),
  )})`;
}

// A core Turn that waits for a sign-in is not active, as main's auth pause
// leaves `execution_status` idle.
function coreTurnInStateSql(
  conversation: Pick<ThreadStatusColumns, "conversationId">,
  states: TurnState[],
): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${juniorTurns} where ${and(
    eq(juniorTurns.conversationId, conversation.conversationId),
    inArray(juniorTurns.state, states),
  )})`;
}

/**
 * Condition on `junior_turn_inbox`: an input of the Conversation waits for a
 * core Turn, as no Turn took it and no rule dropped it.
 */
export function coreInputWaitsWhere(
  conversationId: AnyPgColumn | string,
): SQL | undefined {
  return and(
    eq(juniorTurnInbox.conversationId, conversationId),
    isNull(juniorTurnInbox.turnId),
    isNull(juniorTurnInbox.droppedAt),
  );
}

// Main's execution is pending as soon as it saves the input, and a held
// Event keeps it pending until its delayed wake. Core's input waits in the
// inbox until placement, so it counts as a queued Turn.
function coreInputWaitsSql(
  conversation: Pick<ThreadStatusColumns, "conversationId">,
): SQL<boolean> {
  return sql<boolean>`exists (select 1 from ${juniorTurnInbox} where ${coreInputWaitsWhere(conversation.conversationId)})`;
}

/**
 * SQL: a Turn of the Conversation is queued or running, on either engine:
 * main's execution is active, a core Turn is queued or running, or a core
 * input waits for its Turn.
 */
export function threadIsActiveSql(
  conversation: ThreadStatusColumns,
): SQL<boolean> {
  return sql<boolean>`(${mainExecutionIsActiveSql(conversation)} or ${coreTurnInStateSql(conversation, ["queued", "running"])} or ${coreInputWaitsSql(conversation)})`;
}

/**
 * SQL: the execution status that readers show, on either engine. Main's
 * active status wins. Otherwise a running core Turn reads `running`, and a
 * queued one or a waiting input `pending`, so `executionIsActive` agrees with
 * `threadIsActiveSql`.
 */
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

/**
 * Whether a Turn is queued or running, for a status that
 * `threadExecutionStatusSql` read. It matches `threadIsActiveSql`.
 * Live views poll on it; `status` can read `needs_input` meanwhile.
 */
export function executionIsActive(executionStatus: string): boolean {
  return ACTIVE_EXECUTION_STATUSES.includes(executionStatus);
}

/**
 * SQL: how the Conversation's newest finished Turn that was not stopped
 * ended: the `turn_completed` outcome, or `failed` for `turn_failed`. A
 * stop is not a result, so a cancelled Turn is skipped. Null when no Turn
 * finished. A later Turn does not clear a failure until it finishes.
 */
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
