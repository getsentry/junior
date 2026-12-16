import { eq, sql, type SQL } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import {
  threadSubtree,
  threadSubtreeColumns,
  type ThreadSubtreeScope,
} from "./subtree";

export interface ThreadEventWatermark {
  scopeThreadId: string;
  threadId: string;
  seq: number | null;
  originMs: number | null;
}

export async function readSubtreeEventWatermarks(
  db: JuniorDatabase,
  scope: ThreadSubtreeScope,
): Promise<ThreadEventWatermark[]> {
  const thread = juniorThreads.threadId;
  return await db
    .select({
      scopeThreadId: threadSubtreeColumns.scopeThreadId,
      threadId: thread,
      seq: sql<number | null>`(
        select max(watermark.seq) from junior_thread_events watermark
        where watermark.thread_id = ${thread}
      )`,
      originMs: sql<number | null>`(
        select (extract(epoch from origin.created_at) * 1000)::double precision
        from junior_thread_events origin
        where origin.thread_id = ${thread}
        order by origin.seq
        limit 1
      )`,
    })
    .from(juniorThreads)
    .innerJoin(threadSubtree(scope), eq(threadSubtreeColumns.threadId, thread));
}

export interface SeqRange {
  threadId: string;
  fromSeq: number;
  toSeq: number;
}

export function seqRangeJoin(ranges: readonly SeqRange[]): [SQL, SQL] {
  const rows = sql.join(
    ranges.map(
      (range) =>
        sql`(${range.threadId}::text, ${range.fromSeq}::integer, ${range.toSeq}::integer)`,
    ),
    sql`, `,
  );
  return [
    sql`(values ${rows}) as seq_range(thread_id, from_seq, to_seq)`,
    sql`seq_range.thread_id = ${juniorThreadEvents.threadId}
      and ${juniorThreadEvents.seq} > seq_range.from_seq
      and ${juniorThreadEvents.seq} <= seq_range.to_seq`,
  ];
}
