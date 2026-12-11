import { and, asc, eq, inArray, isNotNull, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreadEvents } from "@/db/schema";

/**
 * Read the text of the first human message for each untitled conversation.
 * Read-time titles use it while the generated title is still unset.
 */
export async function readFirstHumanMessageTexts(
  db: JuniorDatabase,
  conversations: ReadonlyArray<{
    conversationId: string;
    title?: string | null | undefined;
  }>,
): Promise<Map<string, string>> {
  const untitledIds = conversations.flatMap((conversation) =>
    conversation.title ? [] : [conversation.conversationId],
  );
  if (untitledIds.length === 0) return new Map();

  const text = sql<string>`${juniorThreadEvents.payload}->>'text'`;
  const rows = await db
    .selectDistinctOn([juniorThreadEvents.conversationId], {
      conversationId: juniorThreadEvents.conversationId,
      text: text.as("text"),
    })
    .from(juniorThreadEvents)
    .where(
      and(
        inArray(juniorThreadEvents.conversationId, untitledIds),
        eq(juniorThreadEvents.type, "message"),
        sql`${juniorThreadEvents.payload}->>'role' = 'user'`,
        sql`coalesce(${juniorThreadEvents.payload}->'meta'->'author'->>'isBot', 'false') <> 'true'`,
        isNotNull(sql`nullif(btrim(${text}), '')`),
      ),
    )
    .orderBy(
      juniorThreadEvents.conversationId,
      asc(juniorThreadEvents.createdAt),
      asc(juniorThreadEvents.seq),
    );

  return new Map(rows.map((row) => [row.conversationId, row.text]));
}
