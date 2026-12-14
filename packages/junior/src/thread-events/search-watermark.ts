import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorThreadEventEmbeddings } from "@/db/schema/thread-event-embeddings";
import { juniorThreadEventLexemes } from "@/db/schema/thread-event-lexemes";
import { juniorThreadEvents } from "@/db/schema/thread-events";
import { juniorThreads } from "@/db/schema/threads";
import { withThreadEventLock } from "./lock";

export const SEARCHABLE_EVENT_TYPES = [
  "message",
  "message_updated",
  "user_message",
  "assistant_message",
  "tool_result",
] as const;

const searchableTypes: ReadonlySet<string> = new Set(SEARCHABLE_EVENT_TYPES);

const BEFORE_WATERMARK_SEQ = -2;

export interface WrittenEvents {
  nextSeq: number;
  types: readonly string[];
}

export function lastSearchableSeq({
  nextSeq,
  types,
}: WrittenEvents): number | undefined {
  for (let index = types.length - 1; index >= 0; index--) {
    if (searchableTypes.has(types[index]!)) return nextSeq + index;
  }
  return undefined;
}

export function searchWatermarkSet(events: WrittenEvents) {
  const last = lastSearchableSeq(events);
  if (last === undefined) return undefined;
  const conversations = juniorThreads;
  return {
    lastSearchableSeq: sql<number>`greatest(${conversations.lastSearchableSeq}, ${last})`,
    searchIndexedSeq: sql<number>`case when ${conversations.searchIndexedSeq} = ${BEFORE_WATERMARK_SEQ} then ${events.nextSeq - 1} else ${conversations.searchIndexedSeq} end`,
  };
}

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
    .update(juniorThreads)
    .set(set)
    .where(eq(juniorThreads.conversationId, conversationId));
}

export const PURGED_SEARCH_WATERMARK = {
  lastSearchableSeq: null,
  searchIndexedSeq: -1,
};

export async function listUnindexedThreads(
  db: JuniorDatabase,
  limit: number,
): Promise<string[]> {
  const conversations = juniorThreads;
  const rows = await db
    .select({ conversationId: conversations.conversationId })
    .from(conversations)
    .where(gt(conversations.lastSearchableSeq, conversations.searchIndexedSeq))
    .limit(limit);
  return rows.map((row) => row.conversationId);
}

export async function readSearchIndexedSeq(
  db: JuniorDatabase,
  conversationId: string,
): Promise<number | undefined> {
  const conversations = juniorThreads;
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

export async function advanceSearchWatermark(
  executor: JuniorSqlDatabase,
  conversationId: string,
  embedding: { provider: string; model: string } | undefined,
): Promise<{ indexedSeq: number; lastSearchableSeq: number } | undefined> {
  const conversations = juniorThreads;
  const events = juniorThreadEvents;
  const lexemes = juniorThreadEventLexemes;
  const embeddings = juniorThreadEventEmbeddings;
  return await withThreadEventLock(executor, conversationId, async () => {
    const db = executor.db();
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
            ? and(sql`length(${lexemes.lexemes}) > 0`, isNull(embeddings.seq))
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
