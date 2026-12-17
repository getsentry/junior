export function isSpaceRoot(
  conversation:
    | {
        parentThreadId?: string | undefined;
        space?: { id: string } | null | undefined;
      }
    | undefined,
): boolean {
  return Boolean(conversation?.space && !conversation.parentThreadId);
}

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
