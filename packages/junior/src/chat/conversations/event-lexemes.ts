/**
 * Stored full-text lexemes of searchable events, so keyword search reads
 * them instead of parsing every event on each query. The event search task
 * stores them after events are written, from its watermark up. Keyword search
 * computes the lexemes of an event with no stored row, so old history stays
 * searchable.
 */
import { and, asc, eq, gt, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import {
  juniorConversationEventLexemes,
  juniorConversationEvents,
} from "@/db/schema";
import { SEARCHABLE_EVENT_TYPES } from "@/conversation-events/search-watermark";
import { eventSearchTextSql } from "./event-search-text";

// Characters of one event that keyword search and excerpts read. The
// tsvector of this much text stays far below the 1 MB Postgres limit.
const MAX_SEARCHED_EVENT_CHARS = 200_000;
/**
 * Events whose lexemes one call stores by default. A run takes about 4 s on a
 * local Postgres 17 for events of 5 KB each.
 */
export const DEFAULT_MAX_LEXEME_EVENTS = 2_000;
// The Postgres parser keeps a path, a URL, or a repository reference as one
// lexeme. Spaces in their place let a query match each part, such as a file
// name or a pull request number.
const LEXEME_SEPARATORS = "/#\\:@?&=";
// The parser also keeps a number inside a file name, as in `build-7421.log`,
// and reads `-7421` as a negative number. A space between a number and a
// dot or a dash lets a query match the number. `lease.ts` stays one lexeme.
const NUMBER_PUNCTUATION = "(?<=[0-9])[.-]|[.-](?=[0-9])";
const LEXEME_SEPARATOR_SPACES = " ".repeat(LEXEME_SEPARATORS.length);

/**
 * Lexemes of query or event text, split the same way for both. Text that is
 * null gives no lexemes, so an event without text is still stored once.
 */
export function lexemesSql(text: SQL | string): SQL {
  return sql`to_tsvector('english', translate(regexp_replace(coalesce(${text}, ''), ${NUMBER_PUNCTUATION}, ' ', 'g'), ${LEXEME_SEPARATORS}, ${LEXEME_SEPARATOR_SPACES}))`;
}

/** Match event seqs against one array parameter, however many there are. */
export function seqIn(seqs: readonly number[]): SQL {
  return sql`${juniorConversationEvents.seq} = ANY(${`{${seqs.join(",")}}`}::integer[])`;
}

/** Searchable text of the current event row, as far as search reads it. */
export function searchedEventTextSql(): SQL<string | null> {
  return sql<
    string | null
  >`left(${eventSearchTextSql()}, ${MAX_SEARCHED_EVENT_CHARS})`;
}

/**
 * Store the lexemes of the oldest searchable events of one Conversation after
 * `afterSeq` that have none, at most `maxEvents`. Return how many it stored.
 * Retries are safe: a stored row is kept.
 */
export async function storeConversationEventLexemes(
  db: JuniorDatabase,
  conversationId: string,
  {
    afterSeq = -1,
    maxEvents = DEFAULT_MAX_LEXEME_EVENTS,
  }: { afterSeq?: number; maxEvents?: number } = {},
): Promise<number> {
  const events = juniorConversationEvents;
  const stored = juniorConversationEventLexemes;
  // The seqs come first, so Postgres parses only the events it stores. A
  // subquery in their place lets a stale row estimate pick a nested loop
  // that reruns it for each event.
  const unstored = await db
    .select({ seq: events.seq })
    .from(events)
    .leftJoin(
      stored,
      and(
        eq(stored.conversationId, events.conversationId),
        eq(stored.seq, events.seq),
      ),
    )
    .where(
      and(
        eq(events.conversationId, conversationId),
        gt(events.seq, afterSeq),
        inArray(events.type, [...SEARCHABLE_EVENT_TYPES]),
        isNull(stored.seq),
      ),
    )
    .orderBy(asc(events.seq))
    .limit(maxEvents);
  if (unstored.length === 0) return 0;
  const rows = await db
    .insert(stored)
    .select(
      db
        .select({
          conversationId: events.conversationId,
          seq: events.seq,
          lexemes: sql`${lexemesSql(searchedEventTextSql())}`.as("lexemes"),
          createdAt: sql`now()`.as("created_at"),
        })
        .from(events)
        .where(
          and(
            eq(events.conversationId, conversationId),
            seqIn(unstored.map((row) => row.seq)),
          ),
        ),
    )
    .onConflictDoNothing()
    .returning({ seq: stored.seq });
  return rows.length;
}
