import type { QueryClient } from "@tanstack/react-query";
import type { ThreadReportEvent } from "@sentry/junior/api/schema";

import {
  invalidateInboxItemListsOfThread,
  inboxItemListQueryKey,
} from "../inbox/queries";
import { newestMemoryChangeSeq } from "./memoryEvents";

const THREAD_SIDE_READS = ["agents", "memories", "questions", "todos"] as const;

type SideReadSnapshot = {
  detailEtag?: string;
  events?: readonly ThreadReportEvent[];
};

export function threadSideReadQueryKey(
  threadId: string,
  read: (typeof THREAD_SIDE_READS)[number],
) {
  return ["conversation", threadId, read] as const;
}

export function refreshSideReadsOnChange(
  client: QueryClient,
  threadId: string,
  previous: SideReadSnapshot | undefined,
  next: SideReadSnapshot,
) {
  if (
    !previous?.detailEtag ||
    !next.detailEtag ||
    previous.detailEtag === next.detailEtag
  ) {
    return;
  }
  const memoriesChanged =
    newestMemoryChangeSeq(previous.events) !==
    newestMemoryChangeSeq(next.events);
  for (const read of THREAD_SIDE_READS) {
    if (read === "memories" && !memoriesChanged) continue;
    void client.invalidateQueries({
      queryKey: threadSideReadQueryKey(threadId, read),
    });
  }
  void client.invalidateQueries({
    queryKey: inboxItemListQueryKey({ threadId }),
  });
  void invalidateInboxItemListsOfThread(client, threadId);
}
