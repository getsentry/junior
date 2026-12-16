import type { QueryClient } from "@tanstack/react-query";

import {
  invalidateInboxItemListsOfThread,
  inboxItemListQueryKey,
} from "../inbox/queries";

const THREAD_SIDE_READS = ["agents", "memories", "questions", "todos"] as const;

export function threadSideReadQueryKey(
  threadId: string,
  read: (typeof THREAD_SIDE_READS)[number],
) {
  return ["conversation", threadId, read] as const;
}

export function refreshSideReadsOnChange(
  client: QueryClient,
  threadId: string,
  previous: { detailEtag?: string } | undefined,
  next: { detailEtag?: string },
) {
  if (
    !previous?.detailEtag ||
    !next.detailEtag ||
    previous.detailEtag === next.detailEtag
  ) {
    return;
  }
  for (const read of THREAD_SIDE_READS) {
    void client.invalidateQueries({
      queryKey: threadSideReadQueryKey(threadId, read),
    });
  }
  void client.invalidateQueries({
    queryKey: inboxItemListQueryKey({ threadId }),
  });
  void invalidateInboxItemListsOfThread(client, threadId);
}
