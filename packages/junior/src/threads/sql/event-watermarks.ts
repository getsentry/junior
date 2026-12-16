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
  scopeConversationId: string;
  conversationId: string;
  seq: number | null;
  originMs: number | null;
}

export async function readSubtreeEventWatermarks(
  db: JuniorDatabase,
  scope: ThreadSubtreeScope,
): Promise<ThreadEventWatermark[]> {
  const thread = juniorThreads;
  const lastSeqFromEvents = db
    .select({ seq: max(juniorThreadEvents.seq) })
    .from(juniorThreadEvents)
    .where(eq(juniorThreadEvents.threadId, thread.threadId));
  return await db
    .select({
      scopeConversationId: threadSubtreeColumns.scopeConversationId,
      conversationId: thread.threadId,
      seq: sql<
        number | null
      >`coalesce(${thread.lastEventSeq}, (${lastSeqFromEvents}))`,
      originMs: sql<number | null>`(extract(epoch from coalesce(
        ${thread.firstEventAt}, (${firstEventAtQuery(db, thread.threadId)})
      )) * 1000)::double precision`,
    })
    .from(thread)
    .innerJoin(
      threadSubtree(scope),
      eq(threadSubtreeColumns.conversationId, thread.threadId),
    );
}

export interface SeqRange {
  conversationId: string;
  fromSeq: number;
  toSeq: number;
}

export function seqRangeJoin(ranges: readonly SeqRange[]): [SQL, SQL] {
  const rows = sql.join(
    ranges.map(
      (range) =>
        sql`(${range.conversationId}::text, ${range.fromSeq}::integer, ${range.toSeq}::integer)`,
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
