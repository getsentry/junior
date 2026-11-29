// The stored Conversation status (`design/conversation-status.md`). Each
// event that changes it writes it here, with the status that the event
// means. Nothing recomputes it, so a missed event leaves it stale until the
// next one.
import { and, eq, inArray, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { ConversationEventData } from "@/chat/conversations/history";
import type { JuniorDatabase } from "@/db/db";
import { juniorConversationEvents, juniorConversations } from "@/db/schema";
import { nextDetailVersion } from "./detail-version";

/** What one Conversation's own work needs. */
export type StoredConversationStatus =
  | "working"
  | "needs_input"
  | "failed"
  | "stopped"
  | "idle"
  | "done";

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
 * The status of a Turn that ended with a result. A child's blocked result
 * and a stopped Turn are not done.
 */
export function turnEndStatus(input: {
  awaitingAnswer?: true | undefined;
  liveWatch?: true | undefined;
  outcome: "success" | "no_reply" | "cancelled" | "blocked";
}): StoredConversationStatus {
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
    case "turn_completed":
      return {
        status: turnEndStatus({ outcome: data.outcome }),
        endedTurnId: data.turnId,
      };
    case "turn_failed":
      return { status: "failed", endedTurnId: data.turnId };
    case "authorization_requested":
      return { status: "needs_input" };
    case "message":
      // A person's message, such as the record of a dismiss, ends a wait.
      return data.role === "user"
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
  await db
    .update(conversation)
    .set({ status: write.status, detailVersion: nextDetailVersion })
    .where(
      and(
        inArray(conversation.conversationId, [...conversationIds]),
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

// A `turn_started` of another Turn after the start of `turnId`. With no
// start of `turnId`, the comparison is null, so nothing is later.
function laterTurnStart(turnId: string) {
  const events = juniorConversationEvents;
  const started = alias(events, "status_turn_started");
  return sql`select 1 from ${events}
    where ${and(
      eq(events.conversationId, juniorConversations.conversationId),
      eq(events.type, "turn_started"),
      sql`${events.payload}->>'turnId' <> ${turnId}`,
    )}
    and ${events.seq} > (
      select max(${started.seq}) from ${events} as ${started}
      where ${and(
        eq(started.conversationId, juniorConversations.conversationId),
        eq(started.type, "turn_started"),
        sql`${started.payload}->>'turnId' = ${turnId}`,
      )}
    )`;
}
