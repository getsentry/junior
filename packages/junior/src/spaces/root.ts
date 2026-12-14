/**
 * The root of one Space: the Space's top-level Conversation, of any kind.
 * Every other Conversation in the Space is in its tree. It holds the
 * Space's name and visibility, its Participants are the Space's members,
 * and a unique index keeps one root for each Space.
 */
import { eq } from "drizzle-orm";
import type { Thread } from "@/threads/store";
import type { AppContext } from "@/app/context-types";
import { juniorThreads } from "@/db/schema";

/**
 * Return the root of a Space that the caller read. A Space is readable only
 * with its root, so a missing root is a failure.
 */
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
