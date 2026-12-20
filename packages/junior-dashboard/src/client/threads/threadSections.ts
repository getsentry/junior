import type { Thread } from "../types";
import { needsViewer, statusIndicatorState } from "./StatusIndicator";
import {
  calendarDay,
  calendarDaysAgo,
  dateTimeFormat,
  formatTime,
} from "../time";

export type ThreadSection = {
  conversations: Thread[];
  key: string;
  label: string;
};

function groupSections(
  conversations: Thread[],
  sectionOf: (
    conversation: Thread,
  ) => Pick<ThreadSection, "key" | "label"> & { order: number },
): ThreadSection[] {
  const sections = new Map<string, ThreadSection & { order: number }>();
  for (const conversation of newestFirst(conversations)) {
    const section = sectionOf(conversation);
    const existing = sections.get(section.key);
    if (existing) {
      existing.conversations.push(conversation);
    } else {
      sections.set(section.key, { ...section, conversations: [conversation] });
    }
  }
  return [...sections.values()]
    .sort((left, right) => left.order - right.order)
    .map(({ order: _order, ...section }) => section);
}

export function pinnedFirst(conversations: Thread[]): Thread[] {
  return newestFirst(conversations).sort((left, right) => {
    const leftRank = left.pinnedAt ? 0 : 1;
    return (
      leftRank - (right.pinnedAt ? 0 : 1) ||
      (leftRank === 0 ? comparePinOrder(left, right) : 0)
    );
  });
}

const ATTENTION_GROUPS = ["needs_you", "working", "waiting", "done"] as const;

export type AttentionGroup = (typeof ATTENTION_GROUPS)[number];

type Attention = { group: AttentionGroup; time: number };

function attentionSort<T>(
  rows: readonly T[],
  attention: (row: T) => Attention,
): T[] {
  const read = rows.map((row) => {
    const { group, time } = attention(row);
    return { rank: ATTENTION_GROUPS.indexOf(group), row, time };
  });
  read.sort((left, right) => left.rank - right.rank || right.time - left.time);
  return read.map((item) => item.row);
}

function threadAttention(conversation: Thread): Attention {
  const state = statusIndicatorState(conversation);
  return {
    group: needsViewer(state)
      ? "needs_you"
      : state === "working"
        ? "working"
        : conversation.watching
          ? "waiting"
          : "done",
    time: activityTime(conversation),
  };
}

export function attentionOrder(conversations: Thread[]): Thread[] {
  return attentionSort(conversations, threadAttention);
}

export function newestFirst(conversations: Thread[]): Thread[] {
  return [...conversations].sort(
    (left, right) => activityTime(right) - activityTime(left),
  );
}

export function buildTimeSections(
  conversations: Thread[],
  options: { nowMs: number; timeZone: string },
): ThreadSection[] {
  const nowDay = calendarDay(options.nowMs, options.timeZone);
  return groupSections(conversations, (conversation) =>
    threadSection(
      activityTime(conversation),
      nowDay,
      options.nowMs,
      options.timeZone,
    ),
  );
}

function comparePinOrder(left: Thread, right: Thread): number {
  return (
    (left.pinPosition ?? Number.NEGATIVE_INFINITY) -
      (right.pinPosition ?? Number.NEGATIVE_INFINITY) ||
    pinTime(right) - pinTime(left) ||
    left.id.localeCompare(right.id)
  );
}

function pinTime(conversation: Thread): number {
  return conversation.pinnedAt ? Date.parse(conversation.pinnedAt) || 0 : 0;
}

function activityTime(conversation: Thread): number {
  const time = Date.parse(
    conversation.lastMessageAt ?? conversation.lastSeenAt,
  );
  return Number.isFinite(time) ? time : Number.NEGATIVE_INFINITY;
}

function threadSection(
  time: number,
  nowDay: number,
  nowMs: number,
  timeZone: string,
): Pick<ThreadSection, "key" | "label"> & { order: number } {
  if (!Number.isFinite(time)) {
    return { key: "older", label: "Older", order: Number.POSITIVE_INFINITY };
  }

  const ageInDays = Math.max(0, calendarDaysAgo(time, nowDay, timeZone));
  if (ageInDays === 0) return { key: "today", label: "Today", order: 0 };
  if (ageInDays === 1) {
    return { key: "yesterday", label: "Yesterday", order: 1 };
  }
  if (ageInDays <= 7) {
    return { key: "previous-7-days", label: "Previous 7 days", order: 2 };
  }
  if (ageInDays <= 30) {
    return { key: "previous-30-days", label: "Previous 30 days", order: 3 };
  }

  const month = yearMonth(time, timeZone);
  const nowMonth = yearMonth(nowMs, timeZone);
  return {
    key: `month-${month.year}-${month.month}`,
    label: formatTime(time, {
      month: "long",
      timeZone,
      ...(month.year === nowMonth.year ? undefined : { year: "numeric" }),
    }),
    order:
      4 + (nowMonth.year - month.year) * 12 + (nowMonth.month - month.month),
  };
}

function yearMonth(
  time: number,
  timeZone: string,
): { month: number; year: number } {
  const parts = dateTimeFormat({
    month: "numeric",
    timeZone,
    year: "numeric",
  }).formatToParts(time);
  const values = new Map(parts.map((part) => [part.type, Number(part.value)]));
  return { month: values.get("month") ?? 1, year: values.get("year") ?? 0 };
}
