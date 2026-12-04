import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq, max, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { closeReadReplyNotice } from "@/chat/inbox-items/reply-notice";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorConversationEvents,
  juniorConversationReadPositions,
  juniorConversations,
  juniorIdentities,
} from "@/db/schema";
import { throwApiError } from "../http";
import type { ConversationReadPosition } from "../schema/conversation-read-position";
import { readConversationAccessFromSql } from "./access";
import { subqueries } from "@/db/subqueries";

/**
 * Read how far the viewer has read one Conversation, if they have read it.
 *
 * The viewer saw every Message up to one they wrote, also one sent from
 * Slack, so the position is at least their latest Message.
 */
export async function readConversationReadPosition(
  db: JuniorDatabase,
  viewer: User,
  conversationId: string,
): Promise<ConversationReadPosition | undefined> {
  const [row] = await conversationReadPositionQuery(db, viewer, conversationId);
  return row;
}

/** Select the viewer's read position, so other reads can embed it. */
export function conversationReadPositionQuery(
  db: JuniorDatabase,
  viewer: User,
  conversationId: string,
) {
  return db
    .select({
      lastReadSeq: sql<number>`greatest(${juniorConversationReadPositions.lastReadSeq}, (${latestViewerMessageSeq(viewer, conversationId)}))`,
    })
    .from(juniorConversationReadPositions)
    .where(
      and(
        eq(juniorConversationReadPositions.userId, viewer.id),
        eq(juniorConversationReadPositions.conversationId, conversationId),
      ),
    )
    .limit(1);
}

/**
 * The seq of the latest Message that one of the viewer's Identities wrote.
 * The detail state reads it on every poll. Each Identity reads its own
 * newest Message from the end of an index on author and seq. A `max()`
 * over a join with Identities reads every event that a person wrote in
 * the Conversation instead.
 */
function latestViewerMessageSeq(viewer: User, conversationId: string) {
  const newestOwnMessage = subqueries
    .select({ seq: juniorConversationEvents.seq })
    .from(juniorConversationEvents)
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        eq(juniorConversationEvents.actorIdentityId, juniorIdentities.id),
        eq(juniorConversationEvents.type, "message"),
      ),
    )
    .orderBy(desc(juniorConversationEvents.seq))
    .limit(1);
  return subqueries
    .select({ seq: sql<number | null>`max((${newestOwnMessage}))` })
    .from(juniorIdentities)
    .where(eq(juniorIdentities.userId, viewer.id));
}

/**
 * Move the viewer's read position forward. A read that reaches the latest
 * reply closes the viewer's reply notice of the Conversation.
 *
 * The stored value never goes back, so devices can report in any order. A
 * value past the last event is cut to the last event, so a bad client cannot
 * hide messages that arrive later.
 */
export async function markConversationRead(
  db: JuniorDatabase,
  viewer: User,
  conversationId: string,
  body: ConversationReadPosition,
): Promise<ConversationReadPosition> {
  // A scalar max() reads the last seq from the end of the index. Under a
  // join and GROUP BY, Postgres reads every event of the Conversation.
  const lastSeq = db
    .select({ seq: max(juniorConversationEvents.seq) })
    .from(juniorConversationEvents)
    .where(eq(juniorConversationEvents.conversationId, conversationId));
  const [conversation] = await db
    .select({ lastSeq: sql<number | null>`(${lastSeq})` })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId));
  if (!conversation) throwApiError(404, "Conversation not found.");

  await db.transaction(async (tx) => {
    await tx
      .insert(juniorConversationReadPositions)
      .values({
        conversationId,
        lastReadSeq: Math.min(body.lastReadSeq, conversation.lastSeq ?? 0),
        updatedAt: new Date(),
        userId: viewer.id,
      })
      .onConflictDoUpdate({
        target: [
          juniorConversationReadPositions.userId,
          juniorConversationReadPositions.conversationId,
        ],
        set: {
          lastReadSeq: sql`greatest(${juniorConversationReadPositions.lastReadSeq}, excluded.last_read_seq)`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
    await closeReadReplyNotice(tx, {
      conversationId,
      nowMs: Date.now(),
      userId: viewer.id,
    });
  });
  // Return what detail reads, so the cached detail opens at the same place.
  return (await readConversationReadPosition(db, viewer, conversationId))!;
}

/**
 * Store a read report from the dashboard.
 *
 * Only a viewer who may read the transcript can report: a participant, or
 * anyone for a public Conversation. Others get the same 404 as a missing
 * Conversation.
 */
export async function reportConversationRead(
  app: Pick<AppContext, "plugins" | "sql">,
  viewer: User,
  conversationId: string,
  body: ConversationReadPosition,
): Promise<ConversationReadPosition> {
  const db = app.sql.db();
  const access = await readConversationAccessFromSql(
    db,
    [conversationId],
    viewer,
  );
  if (!access.get(conversationId)?.canViewPrivateContent) {
    throwApiError(404, "Conversation not found.");
  }
  return markConversationRead(db, viewer, conversationId, body);
}
