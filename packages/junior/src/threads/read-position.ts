import type { User } from "@sentry/junior-plugin-api";
import { and, desc, eq, max, sql } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { closeReadReplyNotice } from "@/inbox/reply-notice";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorThreadEvents,
  juniorThreadReadPositions,
  juniorThreads,
  juniorIdentities,
} from "@/db/schema";
import { throwApiError } from "@/operations/http";
import type { ThreadReadPosition } from "./schema/read-position";
import { readThreadAccessFromSql } from "./access";
import { subqueries } from "@/db/subqueries";

export async function readThreadReadPosition(
  db: JuniorDatabase,
  viewer: User,
  threadId: string,
): Promise<ThreadReadPosition | undefined> {
  const [row] = await threadReadPositionQuery(db, viewer, threadId);
  return row;
}

export function threadReadPositionQuery(
  db: JuniorDatabase,
  viewer: User,
  threadId: string,
) {
  return db
    .select({
      lastReadSeq: sql<number>`greatest(${juniorThreadReadPositions.lastReadSeq}, (${latestViewerMessageSeq(viewer, threadId)}))`,
    })
    .from(juniorThreadReadPositions)
    .where(
      and(
        eq(juniorThreadReadPositions.userId, viewer.id),
        eq(juniorThreadReadPositions.threadId, threadId),
      ),
    )
    .limit(1);
}

function latestViewerMessageSeq(viewer: User, threadId: string) {
  const newestOwnMessage = subqueries
    .select({ seq: juniorThreadEvents.seq })
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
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
  threadId: string,
  body: ThreadReadPosition,
): Promise<ThreadReadPosition> {
  const lastSeq = db
    .select({ seq: max(juniorThreadEvents.seq) })
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.threadId, threadId));
  const [conversation] = await db
    .select({ lastSeq: sql<number | null>`(${lastSeq})` })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
  if (!conversation) throwApiError(404, "Thread not found.");

  await db.transaction(async (tx) => {
    await tx
      .insert(juniorThreadReadPositions)
      .values({
        threadId,
        lastReadSeq: Math.min(body.lastReadSeq, conversation.lastSeq ?? 0),
        updatedAt: new Date(),
        userId: viewer.id,
      })
      .onConflictDoUpdate({
        target: [
          juniorThreadReadPositions.userId,
          juniorThreadReadPositions.threadId,
        ],
        set: {
          lastReadSeq: sql`greatest(${juniorThreadReadPositions.lastReadSeq}, excluded.last_read_seq)`,
          updatedAt: sql`excluded.updated_at`,
        },
      });
    await closeReadReplyNotice(tx, {
      threadId,
      nowMs: Date.now(),
      userId: viewer.id,
    });
  });
  return (await readThreadReadPosition(db, viewer, threadId))!;
}

export async function reportThreadRead(
  app: Pick<BaseContext, "sql"> & Pick<PluginsContext, "plugins">,
  viewer: User,
  threadId: string,
  body: ThreadReadPosition,
): Promise<ThreadReadPosition> {
  const db = app.sql.db();
  const access = await readThreadAccessFromSql(db, [threadId], viewer);
  if (!access.get(threadId)?.canViewPrivateContent) {
    throwApiError(404, "Thread not found.");
  }
  return markThreadRead(db, viewer, threadId, body);
}
