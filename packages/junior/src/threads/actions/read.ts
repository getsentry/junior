import type { User } from "@sentry/junior-plugin-api";
import { eq, max, sql } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import {
  juniorThreadEvents,
  juniorThreadReadPositions,
  juniorThreads,
} from "@/db/schema";
import { throwApiError } from "@/operations/http";
import { readThreadAccessFromSql } from "@/threads/access";
import { readThreadReadPosition } from "@/threads/read-position";
import type { ThreadReadPosition } from "@/threads/schema/read-position";

export async function markThreadRead(
  app: CoreHooksContext & Pick<BaseContext, "sql">,
  viewer: User,
  threadId: string,
  body: ThreadReadPosition,
): Promise<ThreadReadPosition> {
  const db = app.sql.db();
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
    const read = { nowMs: Date.now(), threadId, userId: viewer.id };
    for (const { coreHooks } of app.coreRegistrations) {
      // oxlint-disable-next-line no-await-in-loop -- The hooks share one transaction, which runs one query at a time.
      await coreHooks?.threadRead?.(tx, read);
    }
  });
  return (await readThreadReadPosition(db, viewer, threadId))!;
}

export async function reportThreadRead(
  app: CoreHooksContext & Pick<BaseContext, "sql">,
  viewer: User,
  threadId: string,
  body: ThreadReadPosition,
): Promise<ThreadReadPosition> {
  const db = app.sql.db();
  const access = await readThreadAccessFromSql(db, [threadId], viewer);
  if (!access.get(threadId)?.canViewPrivateContent) {
    throwApiError(404, "Thread not found.");
  }
  return await markThreadRead(app, viewer, threadId, body);
}
