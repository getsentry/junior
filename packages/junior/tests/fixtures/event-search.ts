import { and, asc, eq, inArray, notExists } from "drizzle-orm";
import { SEARCHABLE_EVENT_TYPES } from "@/thread-events/search-watermark";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEventLexemes, juniorThreadEvents } from "@/db/schema";

/** Read the types of searchable events that have no lexemes. */
export async function readUnindexedEventTypes(
  db: JuniorDatabase,
  conversationId: string,
): Promise<string[]> {
  const events = juniorThreadEvents;
  const lexemes = juniorThreadEventLexemes;
  const rows = await db
    .select({ type: events.type })
    .from(events)
    .where(
      and(
        eq(events.conversationId, conversationId),
        inArray(events.type, [...SEARCHABLE_EVENT_TYPES]),
        notExists(
          db
            .select({ seq: lexemes.seq })
            .from(lexemes)
            .where(
              and(
                eq(lexemes.conversationId, events.conversationId),
                eq(lexemes.seq, events.seq),
              ),
            ),
        ),
      ),
    )
    .orderBy(asc(events.seq));
  return rows.map((row) => row.type);
}
