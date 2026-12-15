import { useMemo } from "react";

import { useThreadsData } from "../api";
import { buildThreads } from "../format";
import type { Thread } from "../types";
import {
  usePendingArchiveThreadUpdates,
  withoutThreads,
  type PendingArchiveThreadUpdate,
} from "./threadArchive";

export function useInboxThreads() {
  const feed = useThreadsData();
  const pendingArchiveUpdates = usePendingArchiveThreadUpdates();
  const conversations = useMemo(
    () =>
      applyPendingArchiveUpdates(
        buildThreads(feed.data?.threads ?? []),
        pendingArchiveUpdates,
      ),
    [feed.data?.threads, pendingArchiveUpdates],
  );
  return { conversations, feed, pendingArchiveUpdates };
}

function applyPendingArchiveUpdates(
  conversations: Thread[],
  updates: PendingArchiveThreadUpdate[],
): Thread[] {
  const byId = new Map(
    conversations
      .filter((conversation) => !conversation.archivedAt)
      .map((conversation) => [conversation.id, conversation]),
  );
  for (const update of updates) {
    if (update.archived) {
      byId.delete(update.threadId);
      continue;
    }
    const existing = byId.get(update.threadId);
    const conversation =
      existing ??
      (update.conversation
        ? buildThreads([update.conversation])[0]
        : undefined);
    if (!conversation) continue;
    byId.set(update.threadId, { ...conversation, archivedAt: null });
  }
  const rows = [...byId.values()].sort((a, b) =>
    b.lastSeenAt.localeCompare(a.lastSeenAt),
  );
  const archivedIds = new Set(
    updates
      .filter((update) => update.archived)
      .map((update) => update.threadId),
  );
  return archivedIds.size === 0
    ? rows
    : withoutThreads(rows, (thread) => archivedIds.has(thread.id));
}
