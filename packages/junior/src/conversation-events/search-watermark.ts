// Event search watermark of each Conversation. Each searchable event write
// raises `last_searchable_seq` under the event lock, which it holds until it
// commits. An index run moves `search_indexed_seq` to just below the first
// searchable event that it did not index. The event search heartbeat starts
// a run for each Conversation where the two differ.
import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorConversationEventEmbeddingSkips } from "@/db/schema/conversation-event-embedding-skips";
import { juniorConversationEventEmbeddings } from "@/db/schema/conversation-event-embeddings";
import { juniorConversationEventLexemes } from "@/db/schema/conversation-event-lexemes";
import { juniorConversationEvents } from "@/db/schema/conversation-events";
import { juniorConversations } from "@/db/schema/conversations";
import { withConversationEventLock } from "./lock";

/** Event types that have searchable text. Other events never match a query. */
export const SEARCHABLE_EVENT_TYPES = [
  "message",
  "message_updated",
  "user_message",
  "assistant_message",
  "tool_result",
] as const;

const searchableTypes: ReadonlySet<string> = new Set(SEARCHABLE_EVENT_TYPES);

// The migration's value for rows from before the watermark. Their first
// searchable write starts the watermark at its own events, so older
// history is not indexed all at once.
const BEFORE_WATERMARK_SEQ = -2;

/** The events of one write: the seq of the first, and each type in order. */
export interface WrittenEvents {
  nextSeq: number;
  types: readonly string[];
}

/** The seq of the last searchable event of a write, if it has one. */
export function lastSearchableSeq({
  nextSeq,
  types,
}: WrittenEvents): number | undefined {
  for (let index = types.length - 1; index >= 0; index--) {
    if (searchableTypes.has(types[index]!)) return nextSeq + index;
  }
  return undefined;
}

/**
 * The Conversation row update that raises the watermark for a write's
 * searchable events, or undefined when the write has none.
 */
export function searchWatermarkSet(events: WrittenEvents) {
  const last = lastSearchableSeq(events);
  if (last === undefined) return undefined;
  const conversations = juniorConversations;
  return {
    lastSearchableSeq: sql<number>`greatest(${conversations.lastSearchableSeq}, ${last})`,
    searchIndexedSeq: sql<number>`case when ${conversations.searchIndexedSeq} = ${BEFORE_WATERMARK_SEQ} then ${events.nextSeq - 1} else ${conversations.searchIndexedSeq} end`,
  };
}

/**
 * Raise the watermark for a write's searchable events. Call it in the
 * transaction that stores them, under `withConversationEventLock`.
 */
export async function markSearchableEvents(
  executor: JuniorSqlDatabase,
  conversationId: string,
  events: WrittenEvents,
): Promise<void> {
  const set = searchWatermarkSet(events);
  if (!set) return;
  // oxlint-disable-next-line junior/touch-conversation-detail -- The watermark is not part of the detail report.
  await executor
    .db()
    .update(juniorConversations)
    .set(set)
    .where(eq(juniorConversations.conversationId, conversationId));
}

/** The watermark of a Conversation whose events were all deleted. */
export const PURGED_SEARCH_WATERMARK = {
  lastSearchableSeq: null,
  searchIndexedSeq: -1,
};

/** Up to `limit` Conversations with searchable events that are not indexed. */
export async function listUnindexedConversations(
  db: JuniorDatabase,
  limit: number,
): Promise<string[]> {
  const conversations = juniorConversations;
  const rows = await db
    .select({ conversationId: conversations.conversationId })
    .from(conversations)
    .where(gt(conversations.lastSearchableSeq, conversations.searchIndexedSeq))
    .limit(limit);
  return rows.map((row) => row.conversationId);
}

/**
 * The seq through which a Conversation's searchable events are indexed, or
 * undefined when none waits.
 */
export async function readSearchIndexedSeq(
  db: JuniorDatabase,
  conversationId: string,
): Promise<number | undefined> {
  const conversations = juniorConversations;
  const [row] = await db
    .select({ seq: conversations.searchIndexedSeq })
    .from(conversations)
    .where(
      and(
        eq(conversations.conversationId, conversationId),
        gt(conversations.lastSearchableSeq, conversations.searchIndexedSeq),
      ),
    );
  return row?.seq;
}

/**
 * Move the watermark up to just below the first searchable event that has
 * no lexemes, or text with neither a vector of `embedding` nor a skip. It
 * checks the stored rows, not what a run did, so a run that read a
 * watermark before a purge or another run cannot move it past events that
 * are not indexed. Return the watermark and the newest searchable seq.
 */
export async function advanceSearchWatermark(
  executor: JuniorSqlDatabase,
  conversationId: string,
  embedding: { provider: string; model: string } | undefined,
): Promise<{ indexedSeq: number; lastSearchableSeq: number } | undefined> {
  const conversations = juniorConversations;
  const events = juniorConversationEvents;
  const lexemes = juniorConversationEventLexemes;
  const embeddings = juniorConversationEventEmbeddings;
  const skips = juniorConversationEventEmbeddingSkips;
  return await withConversationEventLock(executor, conversationId, async () => {
    const db = executor.db();
    // A left join, not `not exists`: under `or`, Postgres hashes every
    // stored vector for `not exists`.
    let unindexed = db
      .select({ seq: sql<number>`min(${events.seq})` })
      .from(events)
      .leftJoin(
        lexemes,
        and(
          eq(lexemes.conversationId, events.conversationId),
          eq(lexemes.seq, events.seq),
        ),
      )
      .$dynamic();
    if (embedding) {
      unindexed = unindexed.leftJoin(
        embeddings,
        and(
          eq(embeddings.conversationId, events.conversationId),
          eq(embeddings.seq, events.seq),
          eq(embeddings.provider, embedding.provider),
          eq(embeddings.model, embedding.model),
        ),
      );
      unindexed = unindexed.leftJoin(
        skips,
        and(
          eq(skips.conversationId, events.conversationId),
          eq(skips.seq, events.seq),
        ),
      );
    }
    const firstUnindexed = unindexed.where(
      and(
        eq(events.conversationId, conversationId),
        gt(events.seq, conversations.searchIndexedSeq),
        lte(events.seq, conversations.lastSearchableSeq),
        inArray(events.type, [...SEARCHABLE_EVENT_TYPES]),
        or(
          isNull(lexemes.seq),
          embedding
            ? and(
                sql`length(${lexemes.lexemes}) > 0`,
                isNull(embeddings.seq),
                isNull(skips.seq),
              )
            : undefined,
        ),
      ),
    );
    const [row] = await db
      .update(conversations)
      .set({
        searchIndexedSeq: sql`greatest(${conversations.searchIndexedSeq}, coalesce((${firstUnindexed}) - 1, ${conversations.lastSearchableSeq}))`,
      })
      .where(
        and(
          eq(conversations.conversationId, conversationId),
          gt(conversations.lastSearchableSeq, conversations.searchIndexedSeq),
        ),
      )
      .returning({
        indexedSeq: conversations.searchIndexedSeq,
        lastSearchableSeq: sql<number>`${conversations.lastSearchableSeq}`,
      });
    return row;
  });
}
