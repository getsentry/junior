import { createContext } from "react";

import type { Thread } from "../types";

/**
 * Map each Thread in the feed, at any depth, to its feed row. The feed holds
 * shown Threads only, so an archived Thread is not in it.
 */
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

/** The feed Threads of the open page, for rows deep in its transcript. */
export const FeedThreads = createContext<ReadonlyMap<string, Thread>>(
  new Map(),
);
