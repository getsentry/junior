import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents } from "@/db/schema";

export async function readFirstHumanMessageTexts(
  db: JuniorDatabase,
  threads: ReadonlyArray<{
    conversationId: string;
    title?: string | null | undefined;
  }>,
): Promise<Map<string, string>> {
  const untitledIds = threads.flatMap((thread) =>
    thread.title ? [] : [thread.conversationId],
  );
  if (untitledIds.length === 0) return new Map();

  const text = sql<string>`${juniorThreadEvents.payload}->>'text'`;
  const rows = await db
    .selectDistinctOn([juniorThreadEvents.threadId], {
      conversationId: juniorThreadEvents.threadId,
      text: text.as("text"),
    })
    .from(juniorThreadEvents)
    .where(
      and(
        inArray(juniorThreadEvents.threadId, untitledIds),
        eq(juniorThreadEvents.type, "message"),
        sql`${juniorThreadEvents.payload}->>'role' = 'user'`,
        sql`coalesce(${juniorThreadEvents.payload}->'meta'->'author'->>'isBot', 'false') <> 'true'`,
        isNotNull(sql`nullif(btrim(${text}), '')`),
      ),
    )
    .orderBy(
      juniorThreadEvents.threadId,
      asc(juniorThreadEvents.createdAt),
      asc(juniorThreadEvents.seq),
    );

  return new Map(rows.map((row) => [row.conversationId, row.text]));
}
