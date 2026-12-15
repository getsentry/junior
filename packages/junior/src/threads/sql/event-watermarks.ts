import { eq, sql, type SQL } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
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
  const thread = juniorThreads.conversationId;
  return await db
    .select({
      scopeConversationId: threadSubtreeColumns.scopeConversationId,
      conversationId: thread,
      seq: sql<number | null>`(
        select max(watermark.seq) from junior_conversation_events watermark
        where watermark.conversation_id = ${thread}
      )`,
      originMs: sql<number | null>`(
        select (extract(epoch from origin.created_at) * 1000)::double precision
        from junior_conversation_events origin
        where origin.conversation_id = ${thread}
        order by origin.seq
        limit 1
      )`,
    })
    .from(juniorThreads)
    .innerJoin(
      threadSubtree(scope),
      eq(threadSubtreeColumns.conversationId, thread),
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
    sql`(values ${rows}) as seq_range(conversation_id, from_seq, to_seq)`,
    sql`seq_range.conversation_id = ${juniorThreadEvents.conversationId}
      and ${juniorThreadEvents.seq} > seq_range.from_seq
      and ${juniorThreadEvents.seq} <= seq_range.to_seq`,
  ];
}
