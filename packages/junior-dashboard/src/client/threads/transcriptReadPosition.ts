import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocalStorage } from "@uidotdev/usehooks";
import { useCallback, useEffect, useRef, useState } from "react";

import {
  threadReadPositionSchema,
  type ThreadDetailReport,
  type ThreadEventPage,
  type ThreadReadPosition,
} from "@sentry/junior/api/schema";
import { CONVERSATION_START_POSITION_STORAGE_KEY as START_POSITION_STORAGE_KEY } from "../../thread-open";
import { put } from "../http";
import { threadDetailQueryKey, threadReadScope } from "./queries";
import { scrollRootFor } from "./transcriptScrollRoot";

const READ_REPORT_DELAY_MS = 750;
const SEQ_ATTRIBUTE = "data-transcript-seq";
const ROW_SELECTOR = `[${SEQ_ATTRIBUTE}]`;
const SCROLL_KEYS = new Set([
  " ",
  "ArrowDown",
  "ArrowUp",
  "End",
  "Home",
  "PageDown",
  "PageUp",
]);

export type ThreadStartPosition = "unread" | "latest";

export type TranscriptUnreadRange = { afterSeq: number; throughSeq: number };

export type ReadPositionAtOpen = {
  lastReadSeq?: number;
  unread?: TranscriptUnreadRange;
  unreadCursor?: string;
  unreadPage?: ThreadEventPage | undefined;
};

export function useThreadStartPosition() {
  return useLocalStorage<ThreadStartPosition>(
    START_POSITION_STORAGE_KEY,
    "unread",
  );
}

export function readThreadStartPosition(): ThreadStartPosition {
  if (typeof window === "undefined") return "unread";
  try {
    const stored = window.localStorage.getItem(START_POSITION_STORAGE_KEY);
    return stored && JSON.parse(stored) === "latest" ? "latest" : "unread";
  } catch {
    return "unread";
  }
}

export function useReadPositionAtOpen(
  detail: DetailAtOpen | undefined,
  fetched: DetailAtOpen | undefined,
): ReadPositionAtOpen {
  const [opened, setOpened] = useState<{ lastReadSeq?: number | undefined }>();
  const [fetchedEnd, setFetchedEnd] = useState<{
    throughSeq?: number | undefined;
    unreadCursor?: string | undefined;
    unreadPage?: ThreadEventPage | undefined;
  }>();
  const read =
    opened ??
    (detail ? { lastReadSeq: detail.readPosition?.lastReadSeq } : undefined);
  if (!opened && read) setOpened(read);
  const end =
    fetchedEnd ??
    (fetched
      ? {
          throughSeq: fetched.events.at(-1)?.seq,
          unreadCursor: fetched.unreadCursor,
          unreadPage: fetched.unreadPage,
        }
      : undefined);
  if (!fetchedEnd && end) setFetchedEnd(end);
  return {
    ...readPositionAtOpen(
      read?.lastReadSeq,
      end ? end.throughSeq : detail?.events.at(-1)?.seq,
    ),
    ...(end?.unreadCursor
      ? { unreadCursor: end.unreadCursor, unreadPage: end.unreadPage }
      : undefined),
  };
}

type DetailAtOpen = {
  events: readonly { seq: number }[];
  readPosition?: ThreadReadPosition | undefined;
  unreadCursor?: string | undefined;
  unreadPage?: ThreadEventPage | undefined;
};

function readPositionAtOpen(
  lastReadSeq: number | undefined,
  throughSeq: number | undefined,
): ReadPositionAtOpen {
  if (lastReadSeq === undefined) return {};
  if (throughSeq === undefined || throughSeq <= lastReadSeq) {
    return { lastReadSeq };
  }
  return { lastReadSeq, unread: { afterSeq: lastReadSeq, throughSeq } };
}

function withReadPosition(
  detail: ThreadDetailReport,
  readPosition: ThreadReadPosition,
): ThreadDetailReport {
  const firstSeq = detail.events[0]?.seq;
  if (
    !detail.unreadCursor ||
    (firstSeq !== undefined && readPosition.lastReadSeq + 1 < firstSeq)
  ) {
    return { ...detail, readPosition };
  }
  const { unreadCursor: _cursor, unreadPage: _page, ...rest } = detail;
  return { ...rest, readPosition };
}

export function useMarkThreadRead(threadId: string) {
  const queryClient = useQueryClient();
  const { mutate } = useMutation({
    scope: threadReadScope(threadId),
    mutationFn: (lastReadSeq: number) =>
      put(
        threadReadPositionSchema,
        `/api/threads/${encodeURIComponent(threadId)}/read-position`,
        { lastReadSeq },
      ),
    onSuccess: (readPosition) => {
      queryClient.setQueryData<ThreadDetailReport>(
        threadDetailQueryKey(threadId),
        (detail) => detail && withReadPosition(detail, readPosition),
      );
    },
  });
  return useCallback(
    (lastReadSeq: number) => {
      const stored = queryClient.getQueryData<ThreadDetailReport>(
        threadDetailQueryKey(threadId),
      )?.readPosition?.lastReadSeq;
      if (stored !== undefined && lastReadSeq <= stored) return;
      mutate(lastReadSeq);
    },
    [threadId, mutate, queryClient],
  );
}

export function useTranscriptReadReporter(input: {
  content: HTMLElement | null;
  lastReadSeq?: number | undefined;
  onRead?: ((seq: number) => void) | undefined;
  engaged?: boolean | undefined;
  paused?: boolean;
}): void {
  const onReadRef = useRef(input.onRead);
  onReadRef.current = input.onRead;
  const pausedRef = useRef(input.paused);
  pausedRef.current = input.paused;
  const reportedRef = useRef(input.lastReadSeq ?? -1);
  const engagedRef = useRef(false);
  const engageRef = useRef<() => void>(undefined);
  const engagedInputRef = useRef(input.engaged);
  engagedInputRef.current = input.engaged;

  useEffect(() => {
    if (
      input.lastReadSeq !== undefined &&
      input.lastReadSeq < reportedRef.current
    ) {
      reportedRef.current = input.lastReadSeq;
    }
  }, [input.lastReadSeq]);
  const enabled = Boolean(input.onRead);

  useEffect(() => {
    if (input.engaged) engageRef.current?.();
  }, [input.engaged]);

  useEffect(() => {
    const content = input.content;
    const root = scrollRootFor(content);
    if (!enabled || !content || !root) return;
    if (typeof IntersectionObserver === "undefined") return;

    const visibleRows = new Set<HTMLElement>();
    let timer: number | undefined;
    let seenSeq: number | null = null;
    const send = () => {
      if (timer !== undefined) window.clearTimeout(timer);
      timer = undefined;
      const seq = seenSeq;
      seenSeq = null;
      if (seq === null || seq <= reportedRef.current) return;
      reportedRef.current = seq;
      onReadRef.current?.(seq);
    };
    const schedule = () => {
      if (
        !engagedRef.current ||
        pausedRef.current ||
        document.visibilityState !== "visible"
      ) {
        return;
      }
      for (const row of visibleRows) {
        const seq = Number(row.dataset["transcriptSeq"]);
        if (Number.isSafeInteger(seq)) seenSeq = Math.max(seenSeq ?? -1, seq);
      }
      if (seenSeq === null) return;
      timer ??= window.setTimeout(send, READ_REPORT_DELAY_MS);
    };
    const onVisibilityChange = () => {
      if (document.visibilityState === "visible") schedule();
      else send();
    };

    const intersections = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const row = entry.target as HTMLElement;
          if (entry.isIntersecting && row.isConnected) visibleRows.add(row);
          else visibleRows.delete(row);
        }
        schedule();
      },
      { root: root === window ? null : (root as HTMLElement) },
    );
    const rowsIn = (node: Node): HTMLElement[] => {
      if (!(node instanceof HTMLElement)) return [];
      const rows = [...node.querySelectorAll<HTMLElement>(ROW_SELECTOR)];
      return node.matches(ROW_SELECTOR) ? [node, ...rows] : rows;
    };
    const observeRows = (node: Node) => {
      for (const row of rowsIn(node)) intersections.observe(row);
    };
    const forgetRows = (node: Node) => {
      for (const row of rowsIn(node)) {
        intersections.unobserve(row);
        visibleRows.delete(row);
      }
    };
    const mutations = new MutationObserver((records) => {
      let seqChanged = false;
      for (const record of records) {
        for (const node of record.addedNodes) observeRows(node);
        for (const node of record.removedNodes) forgetRows(node);
        if (record.type === "attributes") {
          const row = record.target as HTMLElement;
          intersections.observe(row);
          seqChanged ||= visibleRows.has(row);
        }
      }
      if (seqChanged) schedule();
    });
    mutations.observe(content, {
      attributeFilter: [SEQ_ATTRIBUTE],
      childList: true,
      subtree: true,
    });
    observeRows(content);
    const engage = () => {
      if (engagedRef.current) return;
      engagedRef.current = true;
      schedule();
    };
    engageRef.current = engage;
    const inputTarget = root === window ? content : (root as HTMLElement);
    const inputEvents = ["wheel", "touchstart", "pointerdown", "keydown"];
    for (const type of inputEvents) {
      inputTarget.addEventListener(type, engage, { passive: true });
    }
    const onPageKey = (event: KeyboardEvent) => {
      if (
        document.activeElement === document.body &&
        SCROLL_KEYS.has(event.key)
      ) {
        engage();
      }
    };
    document.addEventListener("keydown", onPageKey);
    if (engagedInputRef.current) engage();
    document.addEventListener("visibilitychange", onVisibilityChange);
    return () => {
      send();
      engageRef.current = undefined;
      for (const type of inputEvents) {
        inputTarget.removeEventListener(type, engage);
      }
      document.removeEventListener("keydown", onPageKey);
      intersections.disconnect();
      mutations.disconnect();
      document.removeEventListener("visibilitychange", onVisibilityChange);
    };
  }, [enabled, input.content]);
}
