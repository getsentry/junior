import { and, asc, eq, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorConversationEvents, juniorTurnInbox } from "@/db/schema";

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

  const rows = await firstEventTexts(db, untitledIds).unionAll(
    firstInputTexts(db, untitledIds),
  );
  // History holds the message once a Turn reads its input. Until then, such
  // as just after a dashboard create, only the inbox row has it.
  const texts = new Map<string, string>();
  for (const row of rows.sort((a, b) => a.rank - b.rank)) {
    if (!texts.has(row.conversationId)) {
      texts.set(row.conversationId, row.text);
    }
  }
  return texts;
}

function firstEventTexts(db: JuniorDatabase, conversationIds: string[]) {
  const text = sql<string>`${juniorConversationEvents.payload}->>'text'`;
  return db
    .selectDistinctOn([juniorConversationEvents.conversationId], {
      conversationId: juniorConversationEvents.conversationId,
      rank: sql<number>`0`.mapWith(Number).as("rank"),
      text: text.as("text"),
    })
    .from(juniorConversationEvents)
    .where(
      and(
        inArray(juniorConversationEvents.conversationId, conversationIds),
        eq(juniorConversationEvents.type, "message"),
        sql`${juniorConversationEvents.payload}->>'role' = 'user'`,
        sql`coalesce(${juniorConversationEvents.payload}->'meta'->'author'->>'isBot', 'false') <> 'true'`,
        isNotNull(sql`nullif(btrim(${text}), '')`),
      ),
    )
    .orderBy(
      juniorConversationEvents.conversationId,
      asc(juniorConversationEvents.createdAt),
      asc(juniorConversationEvents.seq),
    );
}

function firstInputTexts(db: JuniorDatabase, conversationIds: string[]) {
  const text = sql<string>`${juniorTurnInbox.payload}->>'text'`;
  return db
    .selectDistinctOn([juniorTurnInbox.conversationId], {
      conversationId: juniorTurnInbox.conversationId,
      rank: sql<number>`1`.mapWith(Number).as("rank"),
      text: text.as("text"),
    })
    .from(juniorTurnInbox)
    .where(
      and(
        inArray(juniorTurnInbox.conversationId, conversationIds),
        isNull(juniorTurnInbox.droppedAt),
        // The same people-only rule as history: no bot input, and no text
        // that the runtime wrote, such as an answer to a question.
        sql`${juniorTurnInbox.payload}->>'authorIsBot' is null`,
        sql`${juniorTurnInbox.payload}->'runtimeInput' is null`,
        isNotNull(sql`nullif(btrim(${text}), '')`),
      ),
    )
    .orderBy(
      juniorTurnInbox.conversationId,
      asc(juniorTurnInbox.sentAt),
      asc(juniorTurnInbox.createdAt),
    );
}
