import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq, max, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { closeReadReplyNotice } from "@/inbox/reply-notice";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadEvents,
  juniorThreadReadPositions,
  juniorThreads,
  juniorIdentities,
} from "@/db/schema";
import { throwApiError } from "@/api/http";
import type { ThreadReadPosition } from "./schema/read-position";
import { readThreadAccessFromSql } from "./access";
import { subqueries } from "@/db/subqueries";

/**
 * Read how far the viewer has read one Conversation, if they have read it.
 *
 * The viewer saw every Message up to one they wrote, also one sent from
 * Slack, so the position is at least their latest Message.
 */
export async function readThreadReadPosition(
  db: JuniorDatabase,
  viewer: User,
  conversationId: string,
): Promise<ThreadReadPosition | undefined> {
  const [row] = await threadReadPositionQuery(db, viewer, conversationId);
  return row;
}

/** Select the viewer's read position, so other reads can embed it. */
export function threadReadPositionQuery(
  db: JuniorDatabase,
  viewer: User,
  conversationId: string,
) {
  return db
    .select({
      lastReadSeq: sql<number>`greatest(${juniorThreadReadPositions.lastReadSeq}, (${latestViewerMessageSeq(viewer, conversationId)}))`,
    })
    .from(juniorThreadReadPositions)
    .where(
      and(
        eq(juniorThreadReadPositions.userId, viewer.id),
        eq(juniorThreadReadPositions.conversationId, conversationId),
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
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.conversationId, conversationId),
        eq(juniorThreadEvents.actorIdentityId, juniorIdentities.id),
        eq(juniorThreadEvents.type, "message"),
      ),
    )
    .orderBy(desc(juniorThreadEvents.seq))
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
export async function markThreadRead(
  db: JuniorDatabase,
  viewer: User,
  conversationId: string,
  body: ThreadReadPosition,
): Promise<ThreadReadPosition> {
  // A scalar max() reads the last seq from the end of the index. Under a
  // join and GROUP BY, Postgres reads every event of the Conversation.
  const lastSeq = db
    .select({ seq: max(juniorThreadEvents.seq) })
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.conversationId, conversationId));
  const [conversation] = await db
    .select({ lastSeq: sql<number | null>`(${lastSeq})` })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId));
  if (!conversation) throwApiError(404, "Conversation not found.");

  await db.transaction(async (tx) => {
    await tx
      .insert(juniorThreadReadPositions)
      .values({
        conversationId,
        lastReadSeq: Math.min(body.lastReadSeq, conversation.lastSeq ?? 0),
        updatedAt: new Date(),
        userId: viewer.id,
      })
      .onConflictDoUpdate({
        target: [
          juniorThreadReadPositions.userId,
          juniorThreadReadPositions.conversationId,
        ],
        set: {
          lastReadSeq: sql`greatest(${juniorThreadReadPositions.lastReadSeq}, excluded.last_read_seq)`,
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
  return (await readThreadReadPosition(db, viewer, conversationId))!;
}

/**
 * Store a read report from the dashboard.
 *
 * Only a viewer who may read the transcript can report: a participant, or
 * anyone for a public Conversation. Others get the same 404 as a missing
 * Conversation.
 */
export async function reportThreadRead(
  app: Pick<AppContext, "plugins" | "sql">,
  viewer: User,
  conversationId: string,
  body: ThreadReadPosition,
): Promise<ThreadReadPosition> {
  const db = app.sql.db();
  const access = await readThreadAccessFromSql(db, [conversationId], viewer);
  if (!access.get(conversationId)?.canViewPrivateContent) {
    throwApiError(404, "Conversation not found.");
  }
  return markThreadRead(db, viewer, conversationId, body);
}
