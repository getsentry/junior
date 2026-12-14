import type { ThreadAccessReader } from "./access";

type ThreadForkLinks = {
  forkIds: string[];
  forkedFrom?: { conversationId: string; title: string | null };
  forkable: boolean;
};

export async function readThreadForks(
  conversationId: string,
  links: ThreadForkLinks,
  readAccess: ThreadAccessReader,
): Promise<{
  canAskQuickQuestion: boolean;
  forkedFrom?: { threadId: string; title?: string };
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
    canAskQuickQuestion: links.forkable,
    forks: forkIds.filter(canOpen),
    ...(forkedFrom && canOpen(forkedFrom.conversationId)
      ? {
          forkedFrom: {
            threadId: forkedFrom.conversationId,
            ...(forkedFrom.title ? { title: forkedFrom.title } : undefined),
          },
        }
      : undefined),
  };
}
