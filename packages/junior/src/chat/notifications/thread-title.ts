import { eq } from "drizzle-orm";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";

export async function readThreadTitle(
  db: JuniorDatabase,
  threadId: string,
): Promise<string | undefined> {
  const rows = await db
    .select({ title: juniorThreads.title })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  return rows[0]?.title?.trim() || undefined;
}
