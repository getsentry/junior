import {
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
  startTransition,
  type RefObject,
} from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { cn } from "@dashboard/lib/utils";
import {
  threadOutlineSchema,
  type ThreadReportEvent,
} from "@sentry/junior/api/schema";

import {
  MessageOutline,
  MessageOutlineItem,
  MessageOutlineList,
  MessageOutlinePreview,
  MessageOutlinePreviewDescription,
  MessageOutlinePreviewMeta,
  MessageOutlinePreviewTitle,
  useMessageOutline,
} from "../components/ui/message-outline";
import { fetchDashboardJson } from "../http";
import { transcriptMessageActorLabel } from "../format";
import { formatTranscriptMessageTime } from "../time";
import type { ThreadTranscript } from "../types";
import {
  threadOutlineItems,
  mergeThreadOutlineItems,
  outlineItemAtSeq,
  type ThreadOutlineItem,
} from "./threadOutlineItems";
import { transcriptMessagesFromEvents } from "./eventTranscript";
import { OutlineStandIn } from "./OutlineStandIn";
import {
  holdsHistoryStart,
  prefetchHistoryAround,
  unheldLinkStart,
  type HistoryStart,
} from "./transcriptAroundHistory";
import { useScrollsWithOutline } from "./transcriptScroller";
import { markTranscriptRow } from "./useMessageLinkJump";

const NO_EVENTS: ThreadReportEvent[] = [];

const JUMP_MARGIN_PX = 12;

export function ThreadOutline(props: {
  conversation: ThreadTranscript | undefined;
  threadId: string;
  events: ThreadReportEvent[];
  onSelect(seq: number): void;
  scrollRef: RefObject<HTMLDivElement | null>;
}) {
  const { scrollRef } = props;
  const events = useDeferredValue(props.events, NO_EVENTS);
  const outline = useThreadOutline(props.threadId).data;
  const items = useMemo(
    () =>
      mergeThreadOutlineItems(
        outline,
        threadOutlineItems(transcriptMessagesFromEvents(events, undefined)),
      ),
    [events, outline],
  );
  const scrollsWithOutline = useScrollsWithOutline();
  const seqsInView = useOutlineSeqsInView(items, scrollRef, scrollsWithOutline);
  const navRef = useRef<HTMLElement>(null);
  const replacesScrollbar = useDisplayed(
    navRef,
    scrollsWithOutline && items.length >= 2,
  );
  const [jumpSeq, setJumpSeq] = useState<number>();
  const [standInSeq, setStandInSeq] = useState<number>();
  const standInIndex =
    replacesScrollbar && props.conversation && standInSeq !== undefined
      ? items.findIndex((item) => item.seq === standInSeq)
      : -1;
  const standIn = items[standInIndex];
  const activeIndex =
    standInIndex >= 0
      ? standInIndex
      : items.findIndex((item) => item.seq === seqsInView.top);
  const lastIndex =
    standInIndex >= 0
      ? standInIndex
      : items.findIndex((item) => item.seq === seqsInView.bottom);
  const inView = useMemo(
    () =>
      replacesScrollbar && activeIndex >= 0
        ? { from: activeIndex, to: Math.max(activeIndex, lastIndex) }
        : undefined,
    [activeIndex, lastIndex, replacesScrollbar],
  );

  const jumpedSeqRef = useRef<number>(undefined);
  const jumpToMountedRow = (seq: number, mark: boolean): boolean => {
    const scroll = scrollRef.current;
    const row = scroll?.querySelector(`[data-transcript-seq="${seq}"]`);
    if (!scroll || !row) return false;
    jumpedSeqRef.current = seq;
    alignRow(scroll, row);
    if (mark) markTranscriptRow(row);
    setJumpSeq(undefined);
    setStandInSeq(undefined);
    return true;
  };
  const select = (seq: number) => {
    if (!replacesScrollbar) {
      props.onSelect(seq);
      setJumpSeq(seq);
      return;
    }
    if (jumpToMountedRow(seq, true)) return;
    setStandInSeq(seq);
    startTransition(() => {
      props.onSelect(seq);
      setJumpSeq(seq);
    });
  };
  const scrubSeqRef = useRef<number>(undefined);
  const scrub = (seq: number) => {
    scrubSeqRef.current = seq;
    if (jumpToMountedRow(seq, false)) return;
    jumpedSeqRef.current = undefined;
    setJumpSeq(undefined);
    setStandInSeq(seq);
  };
  const endScrub = () => {
    const seq = scrubSeqRef.current;
    scrubSeqRef.current = undefined;
    if (seq !== undefined) select(seq);
  };

  useEffect(() => {
    if (jumpSeq === undefined) return;
    const scroll = scrollRef.current;
    const rowAt = () =>
      scroll?.querySelector(`[data-transcript-seq="${jumpSeq}"]`);
    const landed = rowAt();
    if (!scroll || !landed) return;
    setJumpSeq(undefined);
    jumpedSeqRef.current = jumpSeq;
    const align = () => {
      const row = rowAt();
      if (!row || jumpedSeqRef.current !== jumpSeq) return false;
      alignRow(scroll, row);
      return true;
    };
    align();
    markTranscriptRow(landed);
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        if (!align()) return;
        const settled = rowAt();
        if (settled && settled !== landed) markTranscriptRow(settled);
        setStandInSeq((seq) => (seq === jumpSeq ? undefined : seq));
      }),
    );
  }, [events, jumpSeq, scrollRef]);

  const dismissStandIn = () => {
    jumpedSeqRef.current = undefined;
    setJumpSeq(undefined);
    setStandInSeq(undefined);
  };
  const dismissOnKey = useEffectEvent(dismissStandIn);
  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll || standInSeq === undefined) return;
    const dismiss = () => dismissOnKey();
    scroll.addEventListener("keydown", dismiss);
    return () => scroll.removeEventListener("keydown", dismiss);
  }, [scrollRef, standInSeq]);

  const queryClient = useQueryClient();
  const prefetchRef = useRef<{ reading: boolean; seqs: number[] }>({
    reading: false,
    seqs: [],
  });
  const readNextPage = () => {
    const queue = prefetchRef.current;
    if (queue.reading) return;
    let start: HistoryStart | undefined;
    while (!start && queue.seqs.length) {
      start = unheldLinkStart(props.events, { event: queue.seqs.shift()! });
      if (start && holdsHistoryStart(queryClient, props.threadId, start)) {
        start = undefined;
      }
    }
    if (!start) return;
    queue.reading = true;
    void prefetchHistoryAround(queryClient, props.threadId, start).finally(
      () => {
        queue.reading = false;
        readNextPageRef.current();
      },
    );
  };
  const readNextPageRef = useRef(readNextPage);
  useEffect(() => {
    readNextPageRef.current = readNextPage;
  });
  const prefetch = (index: number) => {
    prefetchRef.current.seqs = [index, index - 1, index + 1].flatMap(
      (near) => items[near]?.seq ?? [],
    );
    readNextPage();
  };

  if (items.length < 2) return null;
  const side = scrollsWithOutline ? "right" : "left";
  return (
    <>
      {standIn && props.conversation ? (
        <OutlineStandIn
          conversation={props.conversation}
          item={standIn}
          onDismiss={dismissStandIn}
          topPx={JUMP_MARGIN_PX}
        />
      ) : null}
      <MessageOutline
        data-replaces-scrollbar={replacesScrollbar ? "" : undefined}
        activeIndex={activeIndex}
        aria-label="Thread outline"
        className={cn(
          "absolute inset-y-8 z-20 hidden md:flex",
          side === "left"
            ? "left-1 @min-[62rem]/chat:left-3"
            : "right-1 @min-[62rem]/chat:right-3",
        )}
        itemCount={items.length}
        inView={inView}
        onScrub={
          replacesScrollbar
            ? (index) => {
                const item = items[index];
                if (item) scrub(item.seq);
              }
            : undefined
        }
        onPointerUp={endScrub}
        ref={navRef}
        side={side}
      >
        <MessageOutlineList
          className={
            side === "left"
              ? "@max-[62rem]/chat:pr-0"
              : "@max-[62rem]/chat:pl-0"
          }
        >
          {items.map((item, index) => (
            <MessageOutlineItem
              aria-label={item.title}
              index={index}
              key={item.seq}
              onClick={() => select(item.seq)}
            />
          ))}
        </MessageOutlineList>
        <ThreadOutlinePreview
          conversation={props.conversation}
          items={items}
          prefetch={prefetch}
        />
      </MessageOutline>
    </>
  );
}

export function useThreadOutline(threadId: string, enabled = true) {
  return useQuery({
    enabled,
    gcTime: 0,
    queryFn: ({ signal }) =>
      fetchDashboardJson(
        threadOutlineSchema,
        `/api/threads/${encodeURIComponent(threadId)}/outline`,
        signal,
      ),
    queryKey: ["conversation", threadId, "outline"],
    retry: false,
    staleTime: Infinity,
  });
}

function ThreadOutlinePreview(props: {
  conversation: ThreadTranscript | undefined;
  items: readonly ThreadOutlineItem[];
  prefetch(index: number): void;
}) {
  const { previewIndex } = useMessageOutline();
  const item =
    previewIndex === undefined ? undefined : props.items[previewIndex];
  const prefetch = useEffectEvent(props.prefetch);
  useEffect(() => {
    if (previewIndex !== undefined) prefetch(previewIndex);
  }, [previewIndex]);
  if (!item) return null;
  const meta = [
    props.conversation &&
      transcriptMessageActorLabel(props.conversation, {
        ...item.author,
        parts: [],
        role: "user",
        sourceSeq: item.seq,
      }),
    item.timestamp === undefined
      ? undefined
      : formatTranscriptMessageTime(item.timestamp),
  ].filter(Boolean);
  return (
    <MessageOutlinePreview>
      {meta.length > 0 ? (
        <MessageOutlinePreviewMeta>
          {meta.join(" · ")}
        </MessageOutlinePreviewMeta>
      ) : null}
      <MessageOutlinePreviewTitle>{item.title}</MessageOutlinePreviewTitle>
      {item.reply ? (
        <MessageOutlinePreviewDescription>
          {item.reply}
        </MessageOutlinePreviewDescription>
      ) : null}
    </MessageOutlinePreview>
  );
}

function useOutlineSeqsInView(
  items: readonly ThreadOutlineItem[],
  scrollRef: RefObject<HTMLDivElement | null>,
  withBottom: boolean,
): { bottom: number | undefined; top: number | undefined } {
  const [top, setTop] = useState<number>();
  const [bottom, setBottom] = useState<number>();
  const update = useCallback(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    const viewport = scroll.getBoundingClientRect();
    const viewTop = viewport.top + JUMP_MARGIN_PX;
    let topRowSeq: number | undefined;
    let topRowStart = Infinity;
    let bottomRowSeq: number | undefined;
    let bottomRowStart = -Infinity;
    for (const row of scroll.querySelectorAll<HTMLElement>(
      "[data-transcript-seq]",
    )) {
      const rect = row.getBoundingClientRect();
      if (rect.bottom <= viewTop) continue;
      const seq = Number(row.dataset["transcriptSeq"]);
      if (rect.top < topRowStart) {
        topRowStart = rect.top;
        topRowSeq = seq;
      }
      if (rect.top < viewport.bottom && rect.top > bottomRowStart) {
        bottomRowStart = rect.top;
        bottomRowSeq = seq;
      }
    }
    const itemSeq = (seq: number | undefined) =>
      seq === undefined ? undefined : outlineItemAtSeq(items, seq)?.seq;
    setTop(itemSeq(topRowSeq));
    setBottom(withBottom ? itemSeq(bottomRowSeq) : undefined);
  }, [items, scrollRef, withBottom]);

  useEffect(() => {
    const scroll = scrollRef.current;
    if (!scroll) return;
    let frame = 0;
    const schedule = () => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(update);
    };
    schedule();
    scroll.addEventListener("scroll", schedule, { passive: true });
    const observer = new ResizeObserver(schedule);
    observer.observe(scroll);
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      scroll.removeEventListener("scroll", schedule);
    };
  }, [scrollRef, update]);

  return { bottom, top };
}

function useDisplayed(
  ref: RefObject<HTMLElement | null>,
  enabled: boolean,
): boolean {
  const [displayed, setDisplayed] = useState(false);
  useEffect(() => {
    const element = ref.current;
    if (!enabled || !element) return;
    const observer = new ResizeObserver(() =>
      setDisplayed(element.getClientRects().length > 0),
    );
    observer.observe(element);
    return () => {
      observer.disconnect();
      setDisplayed(false);
    };
  }, [enabled, ref]);
  return enabled && displayed;
}

function alignRow(scroll: HTMLElement, row: Element) {
  scroll.scrollTop +=
    row.getBoundingClientRect().top -
    scroll.getBoundingClientRect().top -
    JUMP_MARGIN_PX;
}
