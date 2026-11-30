/**
 * The root of one Space: the Space's top-level Conversation, of any kind.
 * Every other Conversation in the Space is in its tree. It holds the
 * Space's name and visibility, its Participants are the Space's members,
 * and a unique index keeps one root for each Space.
 */
import { eq } from "drizzle-orm";
import type { Conversation } from "@/chat/conversations/store";
import type { AppContext } from "@/app/context";
import { getConversationStore } from "@/chat/db";
import { juniorConversations } from "@/db/schema";

/**
 * Return the root of a Space that the caller read. A Space is readable only
 * with its root, so a missing root is a failure.
 */
export async function getSpaceRoot(
  app: Pick<AppContext, "sql">,
  spaceId: string,
): Promise<Conversation> {
  const [row] = await app.sql
    .db()
    .select({ id: juniorConversations.conversationId })
    .from(juniorConversations)
    .where(eq(juniorConversations.spaceId, spaceId))
    .limit(1);
  const root = row
    ? await getConversationStore().get({ conversationId: row.id })
    : undefined;
  if (!root) throw new Error("The Space has no root Conversation");
  return root;
}
