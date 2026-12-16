import type { QueryClient } from "@tanstack/react-query";

import {
  invalidateInboxItemListsOfThread,
  inboxItemListQueryKey,
} from "../inbox/queries";
import { isMemoryCaptureEvent } from "./threadMemory";

const THREAD_SIDE_READS = ["agents", "memories", "questions", "todos"] as const;

type SideReadSnapshot = {
  detailEtag?: string;
  events?: readonly {
    seq: number;
    data: { type: string; namespace?: string; name?: string };
  }[];
  turnActive?: boolean;
};

export function threadSideReadQueryKey(
  threadId: string,
  read: (typeof THREAD_SIDE_READS)[number],
) {
  return ["conversation", threadId, read] as const;
}

function newestMemoryCaptureSeq(snapshot: SideReadSnapshot): number {
  let newest = -1;
  for (const event of snapshot.events ?? []) {
    const { data } = event;
    if (
      data.type === "structured_event" &&
      isMemoryCaptureEvent({
        name: data.name ?? "",
        namespace: data.namespace ?? "",
      }) &&
      event.seq > newest
    ) {
      newest = event.seq;
    }
  }
  return newest;
}

function memoriesMayHaveChanged(
  previous: SideReadSnapshot,
  next: SideReadSnapshot,
): boolean {
  return (
    Boolean(previous.turnActive) !== Boolean(next.turnActive) ||
    newestMemoryCaptureSeq(previous) !== newestMemoryCaptureSeq(next)
  );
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
  for (const read of THREAD_SIDE_READS) {
    if (read === "memories" && !memoriesMayHaveChanged(previous, next)) {
      continue;
    }
    void client.invalidateQueries({
      queryKey: threadSideReadQueryKey(threadId, read),
    });
  }
  void client.invalidateQueries({
    queryKey: inboxItemListQueryKey({ threadId }),
  });
  void invalidateInboxItemListsOfThread(client, threadId);
}
