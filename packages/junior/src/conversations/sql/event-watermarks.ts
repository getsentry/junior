import { eq, sql, type SQL } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorConversationEvents, juniorConversations } from "@/db/schema";
import {
  conversationSubtree,
  conversationSubtreeColumns,
  type ConversationSubtreeScope,
} from "./subtree";

/** How far one Conversation's events go, for caches that sum events once. */
export interface ConversationEventWatermark {
  /** The selected Conversation whose subtree has this Conversation. */
  scopeConversationId: string;
  conversationId: string;
  /** The last event seq, or null when the Conversation has no events. */
  seq: number | null;
  /**
   * When the transcript was last purged, or null. A purged Conversation can
   * get new events under the same id, with seq starting again at 0. This
   * time tells them apart. The purge stamps it in the transaction that
   * deletes the events.
   */
  purgedAtMs: number | null;
}

/**
 * Read the event watermark of each selected Conversation and each of its
 * child agents at any depth. One primary key lookup per Conversation.
 */
export async function readSubtreeEventWatermarks(
  db: JuniorDatabase,
  scope: ConversationSubtreeScope,
): Promise<ConversationEventWatermark[]> {
  const conversation = juniorConversations.conversationId;
  return await db
    .select({
      scopeConversationId: conversationSubtreeColumns.scopeConversationId,
      conversationId: conversation,
      seq: sql<number | null>`(
        select max(watermark.seq) from junior_conversation_events watermark
        where watermark.conversation_id = ${conversation}
      )`,
      purgedAtMs: sql<
        number | null
      >`(extract(epoch from ${juniorConversations.transcriptPurgedAt}) * 1000)::double precision`,
    })
    .from(juniorConversations)
    .innerJoin(
      conversationSubtree(scope),
      eq(conversationSubtreeColumns.conversationId, conversation),
    );
}

/** Events after one watermark of a Conversation, up to the next one. */
export interface SeqRange {
  conversationId: string;
  /** Exclusive. */
  fromSeq: number;
  /** Inclusive. */
  toSeq: number;
}

/**
 * Arguments for `innerJoin` that keep only the events inside the seq range of
 * their Conversation. The range is in the index condition, so a read touches
 * only the new events.
 */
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
    sql`seq_range.conversation_id = ${juniorConversationEvents.conversationId}
      and ${juniorConversationEvents.seq} > seq_range.from_seq
      and ${juniorConversationEvents.seq} <= seq_range.to_seq`,
  ];
}
