import type { AppContext } from "@/app/context-types";
import { desc, eq, sql } from "drizzle-orm";
import { juniorThreads } from "@/db/schema";
import { threadKindFromRow } from "./sql/thread-row";
import type { ThreadKind } from "./store";

/** One Thread in a parent chain. */
export interface ThreadLineageEntry {
  conversationId: string;
  kind: ThreadKind;
  parentConversationId?: string;
}

/**
 * Read the parent chain of a Thread in one query, root first, with the
 * Thread last. Returns an empty list when the Thread is missing.
 *
 * The chain stops at a parent that is missing or that is already in the
 * chain. Then the first entry still has a `parentThreadId`, so callers
 * can tell a broken chain from one that ends at a root.
 */
export async function readThreadLineage(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<ThreadLineageEntry[]> {
  // The path stops the walk at the first repeated id, so a bad parent link
  // cannot loop forever.
  const lineage = sql`(
    with recursive lineage(thread_id, parent_thread_id, depth, path) as (
      select selected.thread_id, selected.parent_thread_id, 0, array[selected.thread_id]
      from junior_threads selected
      where selected.thread_id = ${threadId}
      union all
      select parent.thread_id, parent.parent_thread_id, lineage.depth + 1, lineage.path || parent.thread_id
      from junior_threads parent
      join lineage on parent.thread_id = lineage.parent_thread_id
      where parent.thread_id <> all(lineage.path)
    )
    select thread_id, depth from lineage
  ) thread_lineage`;
  const rows = await app.sql
    .db()
    .select({
      conversationId: juniorThreads.conversationId,
      kind: juniorThreads.kind,
      parentConversationId: juniorThreads.parentConversationId,
    })
    .from(juniorThreads)
    .innerJoin(
      lineage,
      eq(sql`thread_lineage.thread_id`, juniorThreads.conversationId),
    )
    .orderBy(desc(sql`thread_lineage.depth`));
  return rows.map((row) => ({
    conversationId: row.conversationId,
    kind: threadKindFromRow(row),
    ...(row.parentConversationId
      ? { parentConversationId: row.parentConversationId }
      : undefined),
  }));
}
