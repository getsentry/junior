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

const HOVER_INTENT_MS = 150;
const TOUCH_INTENT_MS = 50;

export async function prefetchThreadDetail(
  client: QueryClient,
  threadId: string,
): Promise<void> {
  const query = client.getQueryCache().find({
    exact: true,
    queryKey: threadDetailQueryKey(threadId),
  });
  if (query?.isActive()) return;
  await client.prefetchQuery({
    ...threadDetailQueryOptions(threadId),
    queryFn: async ({ signal }): Promise<ThreadSnapshot> => {
      const next = await readThreadData(threadId, signal, undefined, {
        mailbox: true,
        unreadPage: readThreadStartPosition() === "unread",
      });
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

export function usePrefetchThread(threadId: string) {
  const queryClient = useQueryClient();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  const start = (waitMs = HOVER_INTENT_MS) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(
      () => void prefetchThreadDetail(queryClient, threadId),
      waitMs,
    );
  };
  const cancel = () => clearTimeout(timer.current);
  return {
    onBlur: cancel,
    onFocus: () => start(),
    onPointerCancel: cancel,
    onPointerDown: (event: { pointerType: string }) => {
      if (event.pointerType === "touch") start(TOUCH_INTENT_MS);
    },
    onPointerEnter: (event: { pointerType: string }) => {
      if (event.pointerType !== "touch") start();
    },
    onPointerLeave: (event: { pointerType: string }) => {
      if (event.pointerType !== "touch") cancel();
    },
  };
}
