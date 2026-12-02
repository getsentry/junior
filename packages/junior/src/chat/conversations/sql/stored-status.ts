// The stored Conversation status (`design/conversation-status.md`). Each
// event that changes it writes it here, with the status that the event
// means. Nothing recomputes it, so a missed event leaves it stale until the
// next one.
import {
  and,
  eq,
  exists,
  inArray,
  isNotNull,
  or,
  sql,
  type SQL,
} from "drizzle-orm";
import type { AnyPgColumn } from "drizzle-orm/pg-core";
import type { ConversationEventData } from "@/chat/conversations/history";
import { AUTH_WAIT_REASON_PREFIX } from "@/chat/services/auth-pause";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorConversationEvents,
  juniorConversations,
  juniorTurns,
} from "@/db/schema";
import { turnStartedKey } from "@/chat/conversations/turn-keys";
import { nextDetailVersion } from "./detail-version";

/** What one Conversation's own work needs. */
export type StoredConversationStatus =
  | "working"
  | "needs_input"
  | "failed"
  | "stopped"
  | "idle"
  | "done";

/** SQL: the stored status of a row, or an alias's. A null reads `idle`. */
export function conversationStatusColumn(conversation: {
  status: AnyPgColumn;
}): SQL<StoredConversationStatus> {
  return sql<StoredConversationStatus>`coalesce(${conversation.status}, 'idle')`;
}

/** The status that one event sets, and when it may set it. */
export interface ConversationStatusWrite {
  status: StoredConversationStatus;
  /**
   * The Turn that ended. Its write loses to a Turn that started after it,
   * so a late end does not hide newer work.
   */
  endedTurnId?: string;
  /** Write only over this status, such as a wait that a message ends. */
  replaces?: StoredConversationStatus;
}

/**
 * The status of a Turn that ended with a result. A child's blocked result is
 * not done. A cancelled Turn sets none: a stop sets `stopped`, and new input
 * that replaces the Turn has queued work.
 */
export function turnEndStatus(input: {
  awaitingAnswer?: true | undefined;
  liveWatch?: true | undefined;
  outcome: "success" | "no_reply" | "cancelled" | "blocked";
}): StoredConversationStatus | undefined {
  if (input.outcome === "cancelled") return undefined;
  if (input.awaitingAnswer) return "needs_input";
  if (input.liveWatch) return "idle";
  // TODO(dcramer): For a child agent, ask the classifier whether its result
  // completes the parent's task (`done`), and read `idle` if not.
  return input.outcome === "success" || input.outcome === "no_reply"
    ? "done"
    : "idle";
}

/**
 * The status that a stored event sets, if any. A Turn's end with what only
 * its caller knows, such as an open question, comes from the caller.
 */
export function eventStatus(
  data: ConversationEventData,
): ConversationStatusWrite | undefined {
  switch (data.type) {
    case "turn_started":
      return { status: "working" };
    case "turn_completed": {
      const status = turnEndStatus({ outcome: data.outcome });
      return status ? { status, endedTurnId: data.turnId } : undefined;
    }
    case "turn_failed":
      return { status: "failed", endedTurnId: data.turnId };
    case "authorization_requested":
      return { status: "needs_input" };
    case "authorization_completed":
      return { status: "working" };
    case "message":
      // A person's message to the Conversation, such as the record of a
      // dismiss, ends a wait. A Slack thread message that Junior only
      // stored, with no Turn, does not.
      return data.role === "user" &&
        data.meta?.["explicitMention"] !== false &&
        data.meta?.["skippedReason"] === undefined
        ? { status: "done", replaces: "needs_input" }
        : undefined;
    default:
      return undefined;
  }
}

/**
 * Set the stored status of each Conversation for one event. Call it in the
 * write of that event. A stopped Conversation keeps `stopped` until its
 * stop ends.
 */
export async function setConversationStatus(
  db: JuniorDatabase,
  conversationIds: readonly string[],
  write: ConversationStatusWrite,
): Promise<void> {
  if (conversationIds.length === 0) return;
  const conversation = juniorConversations;
  // `working` and `stopped` outrank `needs_input`. While a Conversation
  // waits for a person, any other write is `needs_input`, whatever its
  // guards.
  const blocked =
    write.status === "working" || write.status === "stopped"
      ? []
      : await waitingForPerson(db, conversationIds);
  if (blocked.length > 0) {
    await db
      .update(conversation)
      .set({ status: "needs_input", detailVersion: nextDetailVersion })
      .where(
        and(
          inArray(conversation.conversationId, blocked),
          sql`${conversation.status} is distinct from 'needs_input'`,
          sql`${conversation.stoppedAt} is null`,
        ),
      );
  }
  const rest = conversationIds.filter((id) => !blocked.includes(id));
  if (rest.length === 0) return;
  await db
    .update(conversation)
    .set({ status: write.status, detailVersion: nextDetailVersion })
    .where(
      and(
        inArray(conversation.conversationId, rest),
        sql`${conversation.status} is distinct from ${write.status}`,
        write.status === "stopped"
          ? undefined
          : sql`${conversation.stoppedAt} is null`,
        write.replaces ? eq(conversation.status, write.replaces) : undefined,
        write.endedTurnId
          ? sql`not exists (${laterTurnStart(write.endedTurnId)})`
          : undefined,
      ),
    );
}

/**
 * The Conversations that wait for a person: a core Turn waits on a sign-in,
 * or the Conversation holds input at the automated-turn limit. Main's
 * paused Turns are not in `junior_turns`, so they never match.
 */
async function waitingForPerson(
  db: JuniorDatabase,
  conversationIds: readonly string[],
): Promise<string[]> {
  const conversation = juniorConversations;
  const signInWait = db
    .select({ one: sql`1` })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversation.conversationId),
        eq(juniorTurns.state, "waiting"),
        sql`exists (select 1 from jsonb_array_elements_text(${juniorTurns.waitReasons}) as reason where reason like ${`${AUTH_WAIT_REASON_PREFIX}%`})`,
      ),
    );
  const rows = await db
    .select({ conversationId: conversation.conversationId })
    .from(conversation)
    .where(
      and(
        inArray(conversation.conversationId, [...conversationIds]),
        or(isNotNull(conversation.automatedTurnLimitAt), exists(signInWait)),
      ),
    );
  return rows.map((row) => row.conversationId);
}

// A `turn_started` after the start of `turnId`, which is another Turn's.
// With no start of `turnId`, the comparison is null, so nothing is later.
function laterTurnStart(turnId: string) {
  const events = juniorConversationEvents;
  const onConversation = eq(
    events.conversationId,
    juniorConversations.conversationId,
  );
  return sql`select 1 from ${events}
    where ${and(onConversation, eq(events.type, "turn_started"))}
    and ${events.seq} > (
      select ${events.seq} from ${events}
      where ${and(onConversation, eq(events.idempotencyKey, turnStartedKey(turnId)))}
    )`;
}
