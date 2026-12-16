import type { AppContext } from "@/app/context-types";
import { desc, eq, sql } from "drizzle-orm";
import { juniorThreads } from "@/db/schema";
import { threadKindOf } from "./sql/thread-row";
import type { ThreadKind } from "./store";

export interface ThreadLineageEntry {
  conversationId: string;
  kind: ThreadKind;
  parentConversationId?: string;
}

export async function readThreadLineage(
  app: Pick<AppContext, "sql">,
  threadId: string,
): Promise<ThreadLineageEntry[]> {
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
      conversationId: juniorThreads.threadId,
      kind: juniorThreads.kind,
      parentConversationId: juniorThreads.parentThreadId,
    })
    .from(juniorThreads)
    .innerJoin(
      lineage,
      eq(sql`thread_lineage.thread_id`, juniorThreads.threadId),
    )
    .orderBy(desc(sql`thread_lineage.depth`));
  return rows.map((row) => ({
    conversationId: row.conversationId,
    kind: threadKindOf(row.kind, row.parentConversationId),
    ...(row.parentConversationId
      ? { parentConversationId: row.parentConversationId }
      : undefined),
  }));
}
