import { inArray, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";

/** SQL that advances `detail_version` inside a `juniorThreads` set. */
export const nextDetailVersion = sql`${juniorThreads.detailVersion} + 1`;

function bumpDetailVersion(
  db: JuniorDatabase,
  conversationIds: readonly string[],
) {
  return db
    .update(juniorThreads)
    .set({ detailVersion: nextDetailVersion })
    .where(inArray(juniorThreads.conversationId, [...conversationIds]));
}

/**
 * Return a CTE that marks the detail report of each Conversation as changed,
 * in the same statement as the write that it covers:
 * `db.with(conversationDetailTouch(db, ids)).insert(table)`.
 * Postgres runs a data-modifying CTE even when the statement does not read it,
 * and both changes commit together.
 */
export function threadDetailTouch(
  db: JuniorDatabase,
  conversationIds: readonly string[],
) {
  return db.$with("conversation_detail_touch").as(
    bumpDetailVersion(db, conversationIds).returning({
      conversationId: juniorThreads.conversationId,
    }),
  );
}

/**
 * Mark the detail report of each Conversation as changed, for a write that
 * cannot carry `threadDetailTouch`. Call it after that write, in the same
 * transaction when there is one. A bump before the write lets a detail read
 * store old content under the new version.
 */
export async function touchThreadDetail(
  db: JuniorDatabase,
  conversationIds: readonly string[],
): Promise<void> {
  if (conversationIds.length === 0) return;
  await bumpDetailVersion(db, conversationIds);
}
