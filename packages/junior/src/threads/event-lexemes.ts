import { and, asc, eq, gt, inArray, isNull, sql, type SQL } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEventLexemes, juniorThreadEvents } from "@/db/schema";
import { SEARCHABLE_EVENT_TYPES } from "@/thread-events/search-watermark";
import { eventSearchTextSql } from "./event-search-text";

const MAX_SEARCHED_EVENT_CHARS = 200_000;
export const DEFAULT_MAX_LEXEME_EVENTS = 2_000;
const LEXEME_SEPARATORS = "/#\\:@?&=";
const NUMBER_PUNCTUATION = "(?<=[0-9])[.-]|[.-](?=[0-9])";
const LEXEME_SEPARATOR_SPACES = " ".repeat(LEXEME_SEPARATORS.length);

export function lexemesSql(text: SQL | string): SQL {
  return sql`to_tsvector('english', translate(regexp_replace(coalesce(${text}, ''), ${NUMBER_PUNCTUATION}, ' ', 'g'), ${LEXEME_SEPARATORS}, ${LEXEME_SEPARATOR_SPACES}))`;
}

export function seqIn(seqs: readonly number[]): SQL {
  return sql`${juniorThreadEvents.seq} = ANY(${`{${seqs.join(",")}}`}::integer[])`;
}

export function searchedEventTextSql(): SQL<string | null> {
  return sql<
    string | null
  >`left(${eventSearchTextSql()}, ${MAX_SEARCHED_EVENT_CHARS})`;
}

export async function storeThreadEventLexemes(
  db: JuniorDatabase,
  conversationId: string,
  {
    afterSeq = -1,
    maxEvents = DEFAULT_MAX_LEXEME_EVENTS,
  }: { afterSeq?: number; maxEvents?: number } = {},
): Promise<number> {
  const events = juniorThreadEvents;
  const stored = juniorThreadEventLexemes;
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
