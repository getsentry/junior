import { inArray, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { latestUserMessageQuery } from "@/threads/sql/last-message";

/** Read the latest true user message time for each selected conversation. */
export async function readLastUserMessageAtByThread(
  db: JuniorDatabase,
  conversationIds: string[],
): Promise<Map<string, string>> {
  if (conversationIds.length === 0) return new Map();

  const message = latestUserMessageQuery(db).as("latest_user_message");
  const rows = await db
    .select({
      conversationId: juniorThreads.conversationId,
      messageAt: message.createdAt,
    })
    .from(juniorThreads)
    .leftJoinLateral(message, sql`true`)
    .where(inArray(juniorThreads.conversationId, conversationIds));

  const result = new Map<string, string>();
  for (const { conversationId, messageAt } of rows) {
    if (messageAt) result.set(conversationId, messageAt.toISOString());
  }
  return result;
}
