// The stored Conversation status (`design/conversation-status.md`). One
// function sets it from the row's stored facts, and every write of one of
// those facts calls it. `status-heartbeat.ts` sets it when a time passes.
import {
  and,
  eq,
  inArray,
  isNotNull,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
// ast-grep-ignore: no-host-globals -- Watch writes have no app context; the Watch store reads its state adapter the same way.
import { getDb } from "@/chat/db";
import type { JuniorDatabase } from "@/db/db";
import { juniorConversationEvents, juniorConversations } from "@/db/schema";
import {
  authorizationWaitEndsAt,
  awaitsAuthorization,
} from "./authorization-wait";
import { nextDetailVersion } from "./detail-version";
import { conversationIsActiveSql } from "./status";

/** What one Conversation's own work needs. */
export type StoredConversationStatus =
  | "working"
  | "needs_input"
  | "failed"
  | "stopped"
  | "idle"
  | "done";

/**
 * The event types whose insert can change a status: the Turn lifecycle,
 * the start and end of a sign-in wait, and a person's message.
 */
const STATUS_EVENT_TYPES: ReadonlySet<string> = new Set([
  "turn_started",
  "turn_completed",
  "turn_failed",
  "authorization_requested",
  "authorization_completed",
]);

/** Whether an inserted event can change its Conversation's status. */
export function eventChangesStatus(event: {
  type: string;
  payload: unknown;
}): boolean {
  return (
    STATUS_EVENT_TYPES.has(event.type) ||
    (event.type === "message" &&
      typeof event.payload === "object" &&
      event.payload !== null &&
      "role" in event.payload &&
      event.payload.role === "user")
  );
}

/**
 * SQL: the status of the `junior_conversations` row in scope. When more than
 * one applies, the first wins (`own-order`): `stopped`, `working`,
 * `needs_input`, `failed`, `idle`, `done`. Build it for each query: it binds
 * the app clock.
 */
function storedStatusSql(): SQL<StoredConversationStatus> {
  const conversation = juniorConversations;
  const events = juniorConversationEvents;
  const latest = sql.identifier("status_latest_turn");
  const later = alias(events, "status_later_message");
  // The newest Turn lifecycle event: how the latest Turn ended, or
  // `turn_started` while it has not. It is read once, by name, so Postgres
  // reads one end of `junior_conversation_events_type_idx` per type. A
  // person's later message, such as a dismissed question's record, ends a
  // wait on an answer.
  const latestTurn = sql`(select case
      when ${events.type} <> 'turn_completed' then ${events.type}
      when ${events.payload}->>'awaitingAnswer' = 'true' and not exists (
        select 1 from ${events} as ${later}
        where ${and(
          eq(later.conversationId, events.conversationId),
          eq(later.type, "message"),
          sql`${later.payload}->>'role' = 'user'`,
          sql`${later.seq} > ${events.seq}`,
        )}
      ) then 'awaiting_answer'
      when ${events.payload}->>'outcome' in ('success', 'no_reply') then 'result'
      else ${events.payload}->>'outcome'
    end
    from ${events}
    where ${and(
      eq(events.conversationId, conversation.conversationId),
      inArray(events.type, ["turn_started", "turn_completed", "turn_failed"]),
    )}
    order by ${events.seq} desc
    limit 1)`;
  const turn = sql`${latest}.turn`;
  const now = new Date().toISOString();
  // A result for the latest input with no live Watch is done, for every
  // kind. TODO(dcramer): For a child agent, ask the classifier whether its
  // result completes the parent's task (`done`), and read `idle` if not.
  return sql<StoredConversationStatus>`(select case
      when ${conversation.stoppedAt} is not null then 'stopped'
      when ${conversationIsActiveSql(conversation)} then 'working'
      when ${awaitsAuthorization(conversation.conversationId)} or ${turn} = 'awaiting_answer' then 'needs_input'
      when ${conversation.executionStatus} = 'failed' or ${turn} = 'turn_failed' then 'failed'
      when ${conversation.watchExpiresAt} > ${now}::timestamptz then 'idle'
      when ${turn} = 'result' then 'done'
      else 'idle'
    end
    from (select ${latestTurn} as turn offset 0) as ${latest})`;
}

/**
 * SQL: the next time when the status of the row in scope can change with
 * no write: its last Watch or its sign-in wait ends. Null when no such time
 * is ahead. A time that passes with no change costs one no-op recompute.
 */
function statusExpiresAtSql(): SQL<Date | null> {
  const conversation = juniorConversations;
  const now = new Date().toISOString();
  return sql<Date | null>`least(
    case when ${conversation.watchExpiresAt} > ${now}::timestamptz then ${conversation.watchExpiresAt} end,
    ${authorizationWaitEndsAt(conversation.conversationId)}
  )`;
}

/**
 * Set the stored status of each Conversation to what its stored facts say
 * now, with the time when it can next change on its own. Call it after
 * every write of a fact that the status reads, in the same transaction when
 * there is one. It writes only a value that changed. It skips a row with no
 * status, from before the column, until the backfill fills it with `fill`.
 */
export async function refreshConversationStatus(
  db: JuniorDatabase,
  conversationIds: readonly string[],
  options: { fill?: true } = {},
): Promise<void> {
  if (conversationIds.length === 0) return;
  const next = storedStatusSql();
  const nextExpiresAt = statusExpiresAtSql();
  const { status, statusExpiresAt } = juniorConversations;
  await db
    .update(juniorConversations)
    .set({
      status: next,
      statusExpiresAt: nextExpiresAt,
      detailVersion: nextDetailVersion,
    })
    .where(
      and(
        inArray(juniorConversations.conversationId, [...conversationIds]),
        options.fill
          ? isNull(status)
          : and(
              isNotNull(status),
              sql`(${status}, ${statusExpiresAt}) is distinct from (${next}, ${nextExpiresAt})`,
            ),
      ),
    );
}

/**
 * Store when the last live Watch of a Conversation expires, and recompute
 * its status. `expiresAtMs` is undefined when it has no live Watch.
 */
export async function storeWatchExpiry(
  conversationId: string,
  expiresAtMs: number | undefined,
): Promise<void> {
  // ast-grep-ignore: no-host-globals -- See the import.
  const db = getDb();
  const expiresAt = expiresAtMs === undefined ? null : new Date(expiresAtMs);
  await db
    .update(juniorConversations)
    .set({ watchExpiresAt: expiresAt, detailVersion: nextDetailVersion })
    .where(
      and(
        eq(juniorConversations.conversationId, conversationId),
        sql`${juniorConversations.watchExpiresAt} is distinct from ${expiresAt?.toISOString() ?? null}::timestamptz`,
      ),
    );
  await refreshConversationStatus(db, [conversationId]);
}
