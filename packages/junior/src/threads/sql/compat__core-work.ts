import { eq, sql } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";

export async function compat__recordCoreProgress(
  db: JuniorDatabase,
  threadId: string,
  atMs: number,
): Promise<void> {
  const thread = juniorThreads;
  await db
    .update(thread)
    .set({
      executionUpdatedAt: sql`greatest(coalesce(${thread.executionUpdatedAt}, ${thread.updatedAt}), ${new Date(atMs)})`,
      executionStatus: sql`case when ${thread.executionStatus} = 'failed' then 'idle' else ${thread.executionStatus} end`,
    })
    .where(eq(thread.threadId, threadId));
}
