import { eq } from "drizzle-orm";
import type { Thread } from "@/threads/store";
import type { AppContext } from "@/app/context-types";
import { juniorThreads } from "@/db/schema";

export async function getSpaceRoot(
  app: Pick<AppContext, "sql" | "stores">,
  spaceId: string,
): Promise<Thread> {
  const [row] = await app.sql
    .db()
    .select({ id: juniorThreads.conversationId })
    .from(juniorThreads)
    .where(eq(juniorThreads.spaceId, spaceId))
    .limit(1);
  const root = row
    ? await app.stores.conversations.get({ conversationId: row.id })
    : undefined;
  if (!root) throw new Error("The Space has no root Conversation");
  return root;
}
