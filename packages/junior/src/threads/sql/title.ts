import { eq } from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { nextDetailVersion } from "./detail-version";
import { withThreadMutationLock } from "./store";

/**
 * Replace one Conversation's title. Returns the stored title, or undefined
 * when the Conversation does not exist.
 *
 * recordActivity reads the title and writes it back under the mutation lock,
 * so this write takes the same lock. A concurrent Turn cannot restore the old
 * title.
 */
export async function setThreadTitle(
  executor: JuniorSqlDatabase,
  conversationId: string,
  title: string,
): Promise<string | undefined> {
  return await withThreadMutationLock(executor, conversationId, async () => {
    const [row] = await executor
      .db()
      .update(juniorThreads)
      .set({ detailVersion: nextDetailVersion, title })
      .where(eq(juniorThreads.conversationId, conversationId))
      .returning({ title: juniorThreads.title });
    return row?.title ?? undefined;
  });
}
