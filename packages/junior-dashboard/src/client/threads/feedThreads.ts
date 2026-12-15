import { createContext } from "react";

import type { Thread } from "../types";

export function feedThreadsById(
  conversations: readonly Thread[],
  threads = new Map<string, Thread>(),
): Map<string, Thread> {
  for (const conversation of conversations) {
    if (!conversation.threads) continue;
    for (const thread of conversation.threads) {
      threads.set(thread.id, thread);
    }
    feedThreadsById(conversation.threads, threads);
  }
  return threads;
}

export const FeedThreads = createContext<ReadonlyMap<string, Thread>>(
  new Map(),
);
