import { eq } from "drizzle-orm";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { nextDetailVersion } from "@/db/thread-detail-version";
import { withThreadMutationLock } from "./store";

export async function setThreadTitle(
  executor: JuniorSqlDatabase,
  threadId: string,
  title: string,
): Promise<string | undefined> {
  return await withThreadMutationLock(executor, threadId, async () => {
    const [row] = await executor
      .db()
      .update(juniorThreads)
      .set({ detailVersion: nextDetailVersion, title })
      .where(eq(juniorThreads.threadId, threadId))
      .returning({ title: juniorThreads.title });
    return row?.title ?? undefined;
  });
}
