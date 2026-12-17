import type { Thread } from "../types";
import { attentionOrder } from "./threadSections";

const SIDEBAR_THREAD_LIMIT = 3;

type SidebarThread = { conversation: Thread; depth: number };

export function sidebarThreads(
  root: Pick<Thread, "omittedThreadCount" | "threads">,
  options: { expanded: boolean; selectedId?: string | undefined },
): {
  collapsible: boolean;
  hiddenCount: number;
  omittedCount: number;
  threads: SidebarThread[];
} {
  const direct = attentionOrder(root.threads ?? []);
  const all = flattenThreads(direct, 0);
  const collapsible = direct.length > SIDEBAR_THREAD_LIMIT;
  if (options.expanded || !collapsible) {
    return {
      collapsible,
      hiddenCount: 0,
      omittedCount: root.omittedThreadCount ?? 0,
      threads: all,
    };
  }
  const shownIds = new Set(
    direct
      .slice(0, SIDEBAR_THREAD_LIMIT)
      .map((conversation) => conversation.id),
  );
  const selectedId = options.selectedId;
  const open = selectedId
    ? direct.find((conversation) => holdsThread(conversation, selectedId))
    : undefined;
  if (open) shownIds.add(open.id);
  const shown = flattenThreads(
    direct.filter((conversation) => shownIds.has(conversation.id)),
    0,
  );
  const hiddenCount = all.length - shown.length;
  return {
    collapsible,
    hiddenCount,
    omittedCount: hiddenCount === 0 ? (root.omittedThreadCount ?? 0) : 0,
    threads: shown,
  };
}

function holdsThread(conversation: Thread, id: string): boolean {
  return (
    conversation.id === id ||
    (conversation.threads ?? []).some((thread) => holdsThread(thread, id))
  );
}

function flattenThreads(
  threads: readonly Thread[],
  depth: number,
): SidebarThread[] {
  return threads.flatMap((conversation) => [
    { conversation, depth },
    ...flattenThreads(attentionOrder(conversation.threads ?? []), depth + 1),
  ]);
}
