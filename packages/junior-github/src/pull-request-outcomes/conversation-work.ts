import type {
  PluginCodeChanges,
  UnfinishedWorkResult,
} from "@sentry/junior-plugin-api";

export async function listGitHubConversationWork(
  codeChanges: Pick<PluginCodeChanges, "list">,
  threadIds: string[],
): Promise<Required<UnfinishedWorkResult>> {
  if (threadIds.length === 0) {
    return {
      assignedThreadIds: [],
      threadIds: [],
      finishedWorkAtByThreadId: {},
    };
  }
  const candidates = new Set(threadIds);
  const assigned = new Set<string>();
  const unfinished = new Set<string>();
  const finishedAtById = new Map<string, Date>();
  for (const change of await codeChanges.list({ threadIds })) {
    const finishedAt =
      change.state === "open"
        ? undefined
        : (change.mergedAt ?? change.closedAt);
    for (const threadId of change.threadIds) {
      if (!candidates.has(threadId)) continue;
      assigned.add(threadId);
      if (change.state === "open") unfinished.add(threadId);
      const current = finishedAtById.get(threadId);
      if (finishedAt && (!current || finishedAt > current)) {
        finishedAtById.set(threadId, finishedAt);
      }
    }
  }
  return {
    assignedThreadIds: [...assigned],
    threadIds: [...unfinished],
    finishedWorkAtByThreadId: Object.fromEntries(
      threadIds.flatMap((threadId) => {
        const finishedAt = finishedAtById.get(threadId);
        return finishedAt ? [[threadId, finishedAt.toISOString()]] : [];
      }),
    ),
  };
}
