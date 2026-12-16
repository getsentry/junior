import { createContext, use, useSyncExternalStore } from "react";

import { inboxItemIdFromToolCall } from "../inbox/inboxItemFormat";
import type { WaitingQuestion } from "../inbox/WaitingQuestions";
import { cn } from "../styles";
import type { TranscriptListRow } from "./transcriptListRows";

export type TranscriptAnswerLink = {
  answerIndex: number;
  askIndex: number;
  itemId: string;
  lane: number;
};

export function transcriptAnswerLinks(
  rows: readonly TranscriptListRow[],
): TranscriptAnswerLink[] {
  const askIndexes = new Map<string, number>();
  const links: TranscriptAnswerLink[] = [];
  for (const [index, row] of rows.entries()) {
    if (row.kind !== "entry") continue;
    const { entry } = row;
    if (entry.kind === "tool") {
      const itemId = inboxItemIdFromToolCall(entry.part);
      if (itemId !== undefined) askIndexes.set(itemId, index);
      continue;
    }
    if (entry.kind !== "message" || entry.message.eventType) continue;
    for (const change of entry.message.reviewItemChanges ?? []) {
      const askIndex = askIndexes.get(change.reviewItemId);
      if (change.kind !== "submitted" || askIndex === undefined) continue;
      links.push({
        answerIndex: index,
        askIndex,
        itemId: change.reviewItemId,
        lane: 0,
      });
    }
  }
  const laneEnds: number[] = [];
  for (const link of [...links].sort((a, b) => a.askIndex - b.askIndex)) {
    const free = laneEnds.findIndex((end) => end < link.askIndex);
    link.lane = free < 0 ? laneEnds.length : free;
    laneEnds[link.lane] = link.answerIndex;
  }
  return links;
}

type LinkSegment = { lane: number; part: "start" | "middle" | "end" };

export function createVisibleRowsStore() {
  let range: { endIndex: number; startIndex: number } | null = null;
  const listeners = new Set<() => void>();
  return {
    shows: (index: number) =>
      range !== null && index >= range.startIndex && index <= range.endIndex,
    set(next: { endIndex: number; startIndex: number } | null) {
      if (
        range?.startIndex === next?.startIndex &&
        range?.endIndex === next?.endIndex
      ) {
        return;
      }
      range = next && { endIndex: next.endIndex, startIndex: next.startIndex };
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

type TranscriptAnswerLinksValue = {
  answerIndexes: ReadonlyMap<string, number>;
  askIndexes: ReadonlyMap<string, number>;
  segments: ReadonlyMap<number, readonly LinkSegment[]>;
  visibleRows: ReturnType<typeof createVisibleRowsStore>;
};

export function transcriptAnswerLinksValue(
  links: readonly TranscriptAnswerLink[],
  visibleRows: TranscriptAnswerLinksValue["visibleRows"],
): TranscriptAnswerLinksValue {
  const segments = new Map<number, LinkSegment[]>();
  const add = (index: number, segment: LinkSegment) =>
    segments.set(index, [...(segments.get(index) ?? []), segment]);
  for (const link of links) {
    add(link.askIndex, { lane: link.lane, part: "start" });
    for (let index = link.askIndex + 1; index < link.answerIndex; index += 1) {
      add(index, { lane: link.lane, part: "middle" });
    }
    add(link.answerIndex, { lane: link.lane, part: "end" });
  }
  return {
    answerIndexes: new Map(
      links.map((link) => [link.itemId, link.answerIndex]),
    ),
    askIndexes: new Map(links.map((link) => [link.itemId, link.askIndex])),
    segments,
    visibleRows,
  };
}

export const TranscriptAnswerLinks = createContext<
  TranscriptAnswerLinksValue | undefined
>(undefined);

export function useAnswerLinked(itemId: string): boolean {
  return use(TranscriptAnswerLinks)?.askIndexes.has(itemId) ?? false;
}

const noRows = { shows: () => false, subscribe: () => () => {} };

function useRowInView(
  index: (value: TranscriptAnswerLinksValue) => number | undefined,
): boolean {
  const value = use(TranscriptAnswerLinks);
  const rowIndex = value ? index(value) : undefined;
  const rows = value?.visibleRows ?? noRows;
  return useSyncExternalStore(
    rows.subscribe,
    () => rowIndex !== undefined && rows.shows(rowIndex),
  );
}

export function useAnswerInView(itemId: string): boolean {
  return useRowInView((value) => value.answerIndexes.get(itemId));
}

export const TranscriptShowQuestion = createContext<
  ((question: WaitingQuestion) => void) | undefined
>(undefined);

const LANE_CLASSES = [
  "left-3 md:left-4",
  "left-1 md:left-1.5",
  "left-5 md:left-6.5",
];

const PART_CLASSES = {
  end: "top-0 h-4 md:h-5",
  middle: "inset-y-0",
  start: "bottom-0 h-1.5",
} as const satisfies Record<LinkSegment["part"], string>;

export function TranscriptAnswerLinkSegments(props: { index: number }) {
  const segments = use(TranscriptAnswerLinks)?.segments.get(props.index);
  if (!segments) return null;
  return segments.map((segment) => (
    <span
      aria-hidden="true"
      className={cn(
        "pointer-events-none absolute -z-10 w-0.5 -translate-x-1/2 bg-dashboard-border-emphasis",
        LANE_CLASSES[segment.lane % LANE_CLASSES.length],
        PART_CLASSES[segment.part],
      )}
      key={`${segment.lane}:${segment.part}`}
    />
  ));
}
