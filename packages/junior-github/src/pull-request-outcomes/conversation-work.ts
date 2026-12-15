import type {
  PluginCodeChanges,
  UnfinishedWorkResult,
} from "@sentry/junior-plugin-api";

export async function listGitHubConversationWork(
  codeChanges: Pick<PluginCodeChanges, "list">,
  conversationIds: string[],
): Promise<Required<UnfinishedWorkResult>> {
  if (conversationIds.length === 0) {
    return {
      assignedThreadIds: [],
      threadIds: [],
      finishedWorkAtByThreadId: {},
    };
  }
  const candidates = new Set(conversationIds);
  const assigned = new Set<string>();
  const unfinished = new Set<string>();
  const finishedAtById = new Map<string, Date>();
  for (const change of await codeChanges.list({ threadIds: conversationIds })) {
    const finishedAt =
      change.state === "open"
        ? undefined
        : (change.mergedAt ?? change.closedAt);
    for (const conversationId of change.threadIds) {
      if (!candidates.has(conversationId)) continue;
      assigned.add(conversationId);
      if (change.state === "open") unfinished.add(conversationId);
      const current = finishedAtById.get(conversationId);
      if (finishedAt && (!current || finishedAt > current)) {
        finishedAtById.set(conversationId, finishedAt);
      }
    }
  }
  return {
    assignedThreadIds: [...assigned],
    threadIds: [...unfinished],
    finishedWorkAtByThreadId: Object.fromEntries(
      conversationIds.flatMap((conversationId) => {
        const finishedAt = finishedAtById.get(conversationId);
        return finishedAt ? [[conversationId, finishedAt.toISOString()]] : [];
      }),
    ),
  };
}
