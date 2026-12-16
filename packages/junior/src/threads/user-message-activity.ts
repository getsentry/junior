import { inArray, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { latestUserMessageQuery } from "@/threads/sql/last-message";

export async function readLastUserMessageAtByThread(
  db: JuniorDatabase,
  threadIds: string[],
): Promise<Map<string, string>> {
  if (threadIds.length === 0) return new Map();

  const message = latestUserMessageQuery(db).as("latest_user_message");
  const rows = await db
    .select({
      conversationId: juniorThreads.threadId,
      messageAt: message.createdAt,
    })
    .from(juniorThreads)
    .leftJoinLateral(message, sql`true`)
    .where(inArray(juniorThreads.threadId, threadIds));

  const result = new Map<string, string>();
  for (const { conversationId, messageAt } of rows) {
    if (messageAt) result.set(conversationId, messageAt.toISOString());
  }
  return result;
}
