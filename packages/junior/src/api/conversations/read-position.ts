import type { User } from "@sentry/junior-plugin-api";
import { and, eq, max, sql } from "drizzle-orm";
import { getDb } from "@/chat/db";
import { touchConversationDetail } from "@/chat/conversations/sql/detail-version";
import {
  conversationStatusSql,
  conversationWaitsOnUserSql,
} from "@/chat/conversations/sql/status";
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

/**
 * Read how far the viewer has read one Conversation, if they have read it.
 *
 * The viewer saw every Message up to one they wrote, also one sent from
 * Slack, so the position is at least their latest Message.
 */
export async function readConversationReadPosition(
  viewer: User,
  conversationId: string,
): Promise<ConversationReadPosition | undefined> {
  const [row] = await conversationReadPositionQuery(viewer, conversationId);
  return row;
}

/** Select the viewer's read position, so other reads can embed it. */
export function conversationReadPositionQuery(
  viewer: User,
  conversationId: string,
) {
  return getDb()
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

/** The seq of the latest Message that one of the viewer's Identities wrote. */
function latestViewerMessageSeq(viewer: User, conversationId: string) {
  return getDb()
    .select({ seq: max(juniorConversationEvents.seq) })
    .from(juniorConversationEvents)
    .innerJoin(
      juniorIdentities,
      eq(juniorIdentities.id, juniorConversationEvents.actorIdentityId),
    )
    .where(
      and(
        eq(juniorConversationEvents.conversationId, conversationId),
        eq(juniorConversationEvents.type, "message"),
        eq(juniorIdentities.userId, viewer.id),
      ),
    );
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
  viewer: User,
  conversationId: string,
  body: ConversationReadPosition,
): Promise<ConversationReadPosition> {
  const db = getDb();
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
    const before = await readViewerStatus(tx, conversationId, viewer.id);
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
    // The detail version does not cover read positions, but a starter's
    // read can end a wait on them, also while another person's item keeps
    // the status at `needs_input`. Then polls must reload the status.
    if ((await readViewerStatus(tx, conversationId, viewer.id)) !== before) {
      await touchConversationDetail(tx, [conversationId]);
    }
  });
  // Return what detail reads, so the cached detail opens at the same place.
  return (await readConversationReadPosition(viewer, conversationId))!;
}

function readViewerStatus(
  db: JuniorDatabase,
  conversationId: string,
  userId: string,
) {
  return db
    .select({
      status: sql<string>`concat_ws(':', ${conversationStatusSql(juniorConversations)}, ${conversationWaitsOnUserSql(juniorConversations, userId)})`,
    })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId))
    .then(([row]) => row?.status);
}

/**
 * Store a read report from the dashboard.
 *
 * Only a viewer who may read the transcript can report: a participant, or
 * anyone for a public Conversation. Others get the same 404 as a missing
 * Conversation.
 */
export async function reportConversationRead(
  viewer: User,
  conversationId: string,
  body: ConversationReadPosition,
): Promise<ConversationReadPosition> {
  const access = await readConversationAccessFromSql(
    getDb(),
    [conversationId],
    viewer,
  );
  if (!access.get(conversationId)?.canViewPrivateContent) {
    throwApiError(404, "Conversation not found.");
  }
  return markConversationRead(viewer, conversationId, body);
}
