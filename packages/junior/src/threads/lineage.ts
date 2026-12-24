import type { BaseContext } from "@/base-context";
import { desc, eq, sql } from "drizzle-orm";
import { juniorThreads } from "@/db/schema";
import { threadKindOf } from "./sql/thread-row";
import type { ThreadKind } from "@/records/thread-values";

export interface ThreadLineageEntry {
  threadId: string;
  kind: ThreadKind;
  parentThreadId?: string;
}

export async function readThreadLineage(
  app: Pick<BaseContext, "sql">,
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
      threadId: juniorThreads.threadId,
      kind: juniorThreads.kind,
      parentThreadId: juniorThreads.parentThreadId,
    })
    .from(juniorThreads)
    .innerJoin(
      lineage,
      eq(sql`thread_lineage.thread_id`, juniorThreads.threadId),
    )
    .orderBy(desc(sql`thread_lineage.depth`));
  return rows.map((row) => ({
    threadId: row.threadId,
    kind: threadKindOf(row.kind, row.parentThreadId),
    ...(row.parentThreadId
      ? { parentThreadId: row.parentThreadId }
      : undefined),
  }));
}
