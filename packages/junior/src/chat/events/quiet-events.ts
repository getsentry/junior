import type { AppContext } from "@/app/context-types";
import { readConversationLineage } from "@/chat/conversations/lineage";

/**
 * Whether the Watches of a Conversation get Quiet Events now: only when it has
 * no parent. A child agent reports to its parent only when a Turn ends, so each
 * of its Watch Events starts one. A root can become a Space root's child after
 * it creates a Watch, so read this when an Event arrives or a Watch is
 * reported, not when the Watch is created.
 */
export async function receivesQuietEvents(
  app: Pick<AppContext, "sql">,
  conversationId: string,
): Promise<boolean> {
  const lineage = await readConversationLineage(app, conversationId);
  return !lineage.at(-1)?.parentConversationId;
}
