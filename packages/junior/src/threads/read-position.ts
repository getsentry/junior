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

export async function readThreadReadPosition(
  db: JuniorDatabase,
  viewer: User,
  conversationId: string,
): Promise<ThreadReadPosition | undefined> {
  const [row] = await threadReadPositionQuery(db, viewer, conversationId);
  return row;
}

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

export async function markThreadRead(
  db: JuniorDatabase,
  viewer: User,
  conversationId: string,
  body: ThreadReadPosition,
): Promise<ThreadReadPosition> {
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
  return (await readThreadReadPosition(db, viewer, conversationId))!;
}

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
