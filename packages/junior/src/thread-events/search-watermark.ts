import { and, eq, gt, inArray, isNull, lte, or, sql } from "drizzle-orm";
import type { JuniorDatabase, JuniorSqlDatabase } from "@/db/db";
import { juniorThreadEventEmbeddingSkips } from "@/db/schema/thread-event-embedding-skips";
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
  const threads = juniorThreads;
  return {
    lastSearchableSeq: sql<number>`greatest(${threads.lastSearchableSeq}, ${last})`,
    searchIndexedSeq: sql<number>`case when ${threads.searchIndexedSeq} = ${BEFORE_WATERMARK_SEQ} then ${events.nextSeq - 1} else ${threads.searchIndexedSeq} end`,
  };
}

export async function markSearchableEvents(
  executor: JuniorSqlDatabase,
  threadId: string,
  events: WrittenEvents,
): Promise<void> {
  const set = searchWatermarkSet(events);
  if (!set) return;
  // oxlint-disable-next-line junior/touch-conversation-detail -- The watermark is not part of the detail report.
  await executor
    .db()
    .update(juniorThreads)
    .set(set)
    .where(eq(juniorThreads.threadId, threadId));
}

export const PURGED_SEARCH_WATERMARK = {
  lastSearchableSeq: null,
  searchIndexedSeq: -1,
};

export async function listUnindexedThreads(
  db: JuniorDatabase,
  limit: number,
): Promise<string[]> {
  const threads = juniorThreads;
  const rows = await db
    .select({ conversationId: threads.threadId })
    .from(threads)
    .where(gt(threads.lastSearchableSeq, threads.searchIndexedSeq))
    .limit(limit);
  return rows.map((row) => row.conversationId);
}

export async function readSearchIndexedSeq(
  db: JuniorDatabase,
  threadId: string,
): Promise<number | undefined> {
  const threads = juniorThreads;
  const [row] = await db
    .select({ seq: threads.searchIndexedSeq })
    .from(threads)
    .where(
      and(
        eq(threads.threadId, threadId),
        gt(threads.lastSearchableSeq, threads.searchIndexedSeq),
      ),
    );
  return row?.seq;
}

export async function advanceSearchWatermark(
  executor: JuniorSqlDatabase,
  threadId: string,
  embedding: { provider: string; model: string } | undefined,
): Promise<{ indexedSeq: number; lastSearchableSeq: number } | undefined> {
  const threads = juniorThreads;
  const events = juniorThreadEvents;
  const lexemes = juniorThreadEventLexemes;
  const embeddings = juniorThreadEventEmbeddings;
  const skips = juniorThreadEventEmbeddingSkips;
  return await withThreadEventLock(executor, threadId, async () => {
    const db = executor.db();
    let unindexed = db
      .select({ seq: sql<number>`min(${events.seq})` })
      .from(events)
      .leftJoin(
        lexemes,
        and(eq(lexemes.threadId, events.threadId), eq(lexemes.seq, events.seq)),
      )
      .$dynamic();
    if (embedding) {
      unindexed = unindexed.leftJoin(
        embeddings,
        and(
          eq(embeddings.threadId, events.threadId),
          eq(embeddings.seq, events.seq),
          eq(embeddings.provider, embedding.provider),
          eq(embeddings.model, embedding.model),
        ),
      );
      unindexed = unindexed.leftJoin(
        skips,
        and(eq(skips.threadId, events.threadId), eq(skips.seq, events.seq)),
      );
    }
    const firstUnindexed = unindexed.where(
      and(
        eq(events.threadId, threadId),
        gt(events.seq, threads.searchIndexedSeq),
        lte(events.seq, threads.lastSearchableSeq),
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
      .update(threads)
      .set({
        searchIndexedSeq: sql`greatest(${threads.searchIndexedSeq}, coalesce((${firstUnindexed}) - 1, ${threads.lastSearchableSeq}))`,
      })
      .where(
        and(
          eq(threads.threadId, threadId),
          gt(threads.lastSearchableSeq, threads.searchIndexedSeq),
        ),
      )
      .returning({
        indexedSeq: threads.searchIndexedSeq,
        lastSearchableSeq: sql<number>`${threads.lastSearchableSeq}`,
      });
    return row;
  });
}
