/**
 * Return whether a Conversation is a Space's root: a root with a Space. A
 * Space's other Conversations are its children.
 */
export function isSpaceRoot(
  conversation:
    | {
        parentConversationId?: string | undefined;
        space?: { id: string } | null | undefined;
      }
    | undefined,
): boolean {
  return Boolean(conversation?.space && !conversation.parentConversationId);
}

/**
 * Show a Space root's menu with its Space's archive. The menu's Archive acts
 * on the Space, and the Space actions write its state to the cache at once,
 * before the root's detail reads again.
 */
export function spaceRootMenuState<C extends { archivedAt?: string | null }, D>(
  menu: { conversation: C | undefined; detail: D | undefined },
  space: { archivedAt?: string | null } | undefined,
): { conversation: C | undefined; detail: D | undefined } {
  if (!space || !menu.conversation) return menu;
  return {
    ...menu,
    conversation: { ...menu.conversation, archivedAt: space.archivedAt },
  };
}
