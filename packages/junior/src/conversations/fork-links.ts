import type { ConversationAccessReader } from "./access";

/** Fork links of one Conversation, as stored. */
type ConversationForkLinks = {
  /** Listed forks, oldest first, at most 50. */
  forkIds: string[];
  /** The source of this fork, when it still exists. */
  forkedFrom?: { conversationId: string; title: string | null };
  canAskQuickQuestion: boolean;
};

/**
 * Read fork state for the viewer: whether they can ask a Quick question, and
 * the source and fork links that they can open.
 */
export async function readConversationForks(
  conversationId: string,
  links: ConversationForkLinks,
  readAccess: ConversationAccessReader,
): Promise<{
  canAskQuickQuestion: boolean;
  forkedFrom?: { conversationId: string; title?: string };
  forks: string[];
}> {
  const { forkedFrom, forkIds } = links;
  const access = await readAccess([
    conversationId,
    ...forkIds,
    ...(forkedFrom ? [forkedFrom.conversationId] : []),
  ]);
  const canOpen = (id: string) => access.get(id)?.canViewPrivateContent;
  if (!canOpen(conversationId)) {
    return { canAskQuickQuestion: false, forks: [] };
  }
  return {
    canAskQuickQuestion: links.canAskQuickQuestion,
    forks: forkIds.filter(canOpen),
    ...(forkedFrom && canOpen(forkedFrom.conversationId)
      ? {
          forkedFrom: {
            conversationId: forkedFrom.conversationId,
            ...(forkedFrom.title ? { title: forkedFrom.title } : undefined),
          },
        }
      : undefined),
  };
}
