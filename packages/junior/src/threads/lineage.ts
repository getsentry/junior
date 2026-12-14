import type { AppContext } from "@/app/context-types";
import { desc, eq, sql } from "drizzle-orm";
import { juniorThreads } from "@/db/schema";
import { threadKindFromRow } from "./sql/thread-row";
import type { ThreadKind } from "./store";

/** One Conversation in a parent chain. */
export interface ThreadLineageEntry {
  conversationId: string;
  kind: ThreadKind;
  parentConversationId?: string;
}

/**
 * Read the parent chain of a Conversation in one query, root first, with the
 * Conversation last. Returns an empty list when the Conversation is missing.
 *
 * The chain stops at a parent that is missing or that is already in the
 * chain. Then the first entry still has a `parentThreadId`, so callers
 * can tell a broken chain from one that ends at a root.
 */
export async function readThreadLineage(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<ThreadLineageEntry[]> {
  // The path stops the walk at the first repeated id, so a bad parent link
  // cannot loop forever.
  const lineage = sql`(
    with recursive lineage(conversation_id, parent_conversation_id, depth, path) as (
      select selected.conversation_id, selected.parent_conversation_id, 0, array[selected.conversation_id]
      from junior_conversations selected
      where selected.conversation_id = ${conversationId}
      union all
      select parent.conversation_id, parent.parent_conversation_id, lineage.depth + 1, lineage.path || parent.conversation_id
      from junior_conversations parent
      join lineage on parent.conversation_id = lineage.parent_conversation_id
      where parent.conversation_id <> all(lineage.path)
    )
    select conversation_id, depth from lineage
  ) conversation_lineage`;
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
      eq(
        sql`conversation_lineage.conversation_id`,
        juniorThreads.conversationId,
      ),
    )
    .orderBy(desc(sql`conversation_lineage.depth`));
  return rows.map((row) => ({
    conversationId: row.conversationId,
    kind: threadKindFromRow(row),
    ...(row.parentConversationId
      ? { parentConversationId: row.parentConversationId }
      : undefined),
  }));
}
