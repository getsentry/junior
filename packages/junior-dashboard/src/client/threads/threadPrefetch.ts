import { useEffect, useRef } from "react";
import { type QueryClient, useQueryClient } from "@tanstack/react-query";

import {
  threadDetailQueryKey,
  threadDetailQueryOptions,
  readThreadData,
  type ThreadSnapshot,
} from "./queries";
import { refreshSideReadsOnChange } from "./threadSideReads";
import { readThreadStartPosition } from "./transcriptReadPosition";

// Long enough that a pointer moving across the list fetches nothing.
const HOVER_INTENT_MS = 150;

/**
 * Fetch the detail as the open of the Conversation would: with the mailbox
 * and the unread page, and with no cached copy to compare. The next visit
 * uses this fetch as its open fetch. A failed fetch resolves too: the open
 * then fetches again.
 */
export async function prefetchThreadDetail(
  client: QueryClient,
  threadId: string,
): Promise<void> {
  const query = client.getQueryCache().find({
    exact: true,
    queryKey: threadDetailQueryKey(threadId),
  });
  // An open Conversation polls by itself. A row menu only reads the cache,
  // so its observer does not count.
  if (query?.isActive()) return;
  await client.prefetchQuery({
    ...threadDetailQueryOptions(threadId),
    queryFn: async ({ signal }): Promise<ThreadSnapshot> => {
      const next = await readThreadData(threadId, signal, undefined, {
        mailbox: true,
        unreadPage: readThreadStartPosition() === "unread",
      });
      // The open fetch compares with this ETag, so it cannot see the change.
      refreshSideReadsOnChange(
        client,
        threadId,
        client.getQueryData(threadDetailQueryKey(threadId)),
        next,
      );
      return { ...next, prefetchedAtMs: Date.now() };
    },
  });
}

/**
 * Prefetch a Conversation when the pointer rests on its list row or the row
 * gets focus, so the open can show it at once.
 */
export function usePrefetchThread(threadId: string) {
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const start = () => {
    clearTimeout(timer.current);
    timer.current = setTimeout(
      () => void prefetchThreadDetail(queryClient, threadId),
      HOVER_INTENT_MS,
    );
  };
  const cancel = () => clearTimeout(timer.current);
  return {
    onBlur: cancel,
    onFocus: start,
    // A tap opens the row at once, so a touch gives no time to prefetch.
    onPointerEnter: (event: { pointerType: string }) => {
      if (event.pointerType !== "touch") start();
    },
    onPointerLeave: cancel,
  };
}
