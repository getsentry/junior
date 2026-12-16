import { useMutation } from "@tanstack/react-query";
import { createContext, useContext, useRef } from "react";

import {
  threadCatchUpSchema,
  type ThreadCatchUp,
  type ThreadDetailReport,
} from "@sentry/junior/api/schema";
import { post } from "../http";
import { recordCatchUpOffered } from "../sentry";
import type { TranscriptUnreadRange } from "./transcriptReadPosition";

const CATCH_UP_MIN_TURNS = 2;

export type ThreadCatchUpState = {
  data?: ThreadCatchUp | undefined;
  error: boolean;
  markOffered(): void;
  pending: boolean;
  request(): void;
  unreadMessages: UnreadMessageCount;
};

type UnreadMessageCount = { count: number; more: boolean };

function countLoadedUnreadMessages(
  events: ThreadDetailReport["events"],
  unread: TranscriptUnreadRange,
  pages: { hasNewerPage: boolean; hasPreviousPage: boolean },
): UnreadMessageCount {
  const first = events[0];
  return {
    count: events.filter(
      (event) =>
        event.seq > unread.afterSeq &&
        event.seq <= unread.throughSeq &&
        event.data.type === "message",
    ).length,
    more:
      pages.hasNewerPage ||
      Boolean(
        pages.hasPreviousPage && first && first.seq > unread.afterSeq + 1,
      ),
  };
}

function hasEnoughUnread(
  events: ThreadDetailReport["events"],
  unread: TranscriptUnreadRange,
  pages: { hasNewerPage: boolean; hasPreviousPage: boolean },
): boolean {
  if (pages.hasNewerPage) return true;
  const first = events[0];
  if (pages.hasPreviousPage && first && first.seq > unread.afterSeq) {
    return true;
  }
  let turns = 0;
  for (const event of events) {
    if (event.seq <= unread.afterSeq || event.seq > unread.throughSeq) continue;
    if (
      event.data.type === "turn_lifecycle" &&
      event.data.state !== "started"
    ) {
      turns += 1;
    }
  }
  return turns >= CATCH_UP_MIN_TURNS;
}

export function useThreadCatchUp(input: {
  threadId: string;
  events?: ThreadDetailReport["events"] | undefined;
  hasNewerPage: boolean;
  hasPreviousPage: boolean;
  unread?: TranscriptUnreadRange | undefined;
}): ThreadCatchUpState | undefined {
  const { unread } = input;
  const mutation = useMutation({
    mutationFn: (range: TranscriptUnreadRange) =>
      post(
        threadCatchUpSchema,
        `/api/threads/${encodeURIComponent(input.threadId)}/catch-up`,
        range,
      ),
  });
  const offeredRange = useRef<string | undefined>(undefined);
  const asked = !mutation.isIdle;
  if (
    !unread ||
    (!asked && (!input.events || !hasEnoughUnread(input.events, unread, input)))
  ) {
    return undefined;
  }
  return {
    data: mutation.data,
    error: mutation.isError,
    markOffered: () => {
      const range = `${input.threadId}:${unread.afterSeq}`;
      if (offeredRange.current === range) return;
      offeredRange.current = range;
      recordCatchUpOffered(input.threadId);
    },
    pending: mutation.isPending,
    request: () => mutation.mutate(unread),
    unreadMessages: countLoadedUnreadMessages(
      input.events ?? [],
      unread,
      input,
    ),
  };
}

export const ThreadCatchUpContext = createContext<
  ThreadCatchUpState | undefined
>(undefined);

export function useThreadCatchUpState() {
  return useContext(ThreadCatchUpContext);
}
