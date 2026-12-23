import { eq } from "drizzle-orm";
import type { Thread } from "@/threads/store";
import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import { juniorThreads } from "@/db/schema";

export async function getSpaceRoot(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  spaceId: string,
): Promise<Thread> {
  const [row] = await app.sql
    .db()
    .select({ id: juniorThreads.threadId })
    .from(juniorThreads)
    .where(eq(juniorThreads.spaceId, spaceId))
    .limit(1);
  const root = row
    ? await app.stores.threads.get({ threadId: row.id })
    : undefined;
  if (!root) throw new Error("The Space has no root Thread");
  return root;
}
