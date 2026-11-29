import { and, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn } from "drizzle-orm/pg-core";
import type { EndedTurn } from "@/chat/conversations/turn-update";
import { juniorConversationEvents } from "@/db/schema";

/** The `junior_conversations` columns, or an alias's, that status reads. */
export interface ConversationStatusColumns {
  conversationId: AnyPgColumn;
  executionStatus: AnyPgColumn;
  kind: AnyPgColumn;
  location: AnyPgColumn;
  parentConversationId: AnyPgColumn;
  rootConversationId: AnyPgColumn;
  stoppedAt: AnyPgColumn;
}

// Execution is pending, running, or paused for another execution slice.
// TODO(dcramer): Drop awaiting_resume with the store reader's alias for it.
const ACTIVE_EXECUTION_STATUSES = [
  "pending",
  "running",
  "paused",
  "awaiting_resume",
];

/** SQL: a Turn of the Conversation is queued or running. */
export function conversationIsActiveSql(
  conversation: Pick<ConversationStatusColumns, "executionStatus">,
): SQL<boolean> {
  return sql<boolean>`${conversation.executionStatus} in (${sql.raw(
    ACTIVE_EXECUTION_STATUSES.map((status) => `'${status}'`).join(", "),
  )})`;
}

/**
 * Whether a Turn is queued or running, for a row that is already read. It
 * matches `conversationIsActiveSql`. Live views poll on it; `status` can
 * read `needs_input` meanwhile.
 */
export function executionIsActive(executionStatus: string): boolean {
  return ACTIVE_EXECUTION_STATUSES.includes(executionStatus);
}

const turnAfterFailure = alias(
  juniorConversationEvents,
  "status_turn_after_failure",
);

/**
 * SQL: the latest Turn of the Conversation failed with no newer input.
 * Execution is `failed`, or the newest Turn lifecycle Event is
 * `turn_failed`. Events are durable; the Redis Turn record expires. Stats
 * count it; the status reads it as input that the starter needs to give.
 */
export function conversationTurnFailedSql(
  conversation: Pick<
    ConversationStatusColumns,
    "conversationId" | "executionStatus"
  >,
): SQL<boolean> {
  // Each read is one end of
  // `junior_conversation_events_type_idx (conversation_id, type, seq)`.
  // Most Conversations have no failed Turn, so the read of the newest one
  // finds nothing, and the check for a later Turn does not run.
  return sql<boolean>`(${conversation.executionStatus} = 'failed' or coalesce((
    select not exists (
      select 1 from ${juniorConversationEvents} as ${turnAfterFailure}
      where ${turnAfterFailure.conversationId} = ${juniorConversationEvents.conversationId}
        and ${turnAfterFailure.type} in ('turn_started', 'turn_completed')
        and ${turnAfterFailure.seq} > ${juniorConversationEvents.seq}
    )
    from ${juniorConversationEvents}
    where ${and(
      eq(juniorConversationEvents.conversationId, conversation.conversationId),
      eq(juniorConversationEvents.type, "turn_failed"),
    )}
    order by ${desc(juniorConversationEvents.seq)}
    limit 1
  ), false))`;
}

/**
 * SQL: how the Conversation's newest finished Turn that was not stopped
 * ended: the `turn_completed` outcome, or `failed` for `turn_failed`. A
 * stop is not a result, so a cancelled Turn is skipped. Null when no Turn
 * finished. Unlike `conversationTurnFailedSql`, a later Turn does not clear
 * a failure until it finishes.
 */
export function conversationLastTurnOutcomeSql(
  conversation: Pick<ConversationStatusColumns, "conversationId">,
): SQL<EndedTurn["outcome"] | "failed" | null> {
  return sql<
    EndedTurn["outcome"] | "failed" | null
  >`(select case when ${juniorConversationEvents.type} = 'turn_failed' then 'failed' else ${juniorConversationEvents.payload}->>'outcome' end from ${juniorConversationEvents} where ${and(
    eq(juniorConversationEvents.conversationId, conversation.conversationId),
    inArray(juniorConversationEvents.type, ["turn_completed", "turn_failed"]),
  )} and coalesce(${juniorConversationEvents.payload}->>'outcome', '') <> 'cancelled' order by ${juniorConversationEvents.seq} desc limit 1)`;
}
