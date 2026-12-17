import { eq, max, sql, type SQL } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import { firstEventAtQuery } from "@/thread-events/store";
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
  const lastSeqFromEvents = db
    .select({ seq: max(juniorThreadEvents.seq) })
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.threadId, thread));
  return await db
    .select({
      scopeThreadId: threadSubtreeColumns.scopeThreadId,
      threadId: thread,
      seq: sql<
        number | null
      >`coalesce(${juniorThreads.lastEventSeq}, (${lastSeqFromEvents}))`,
      originMs: sql<number | null>`(extract(epoch from coalesce(
        ${juniorThreads.firstEventAt}, (${firstEventAtQuery(db, thread)})
      )) * 1000)::double precision`,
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
