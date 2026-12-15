import type {
  InboxSnoozeTrigger,
  InboxItemPayload,
} from "@sentry/junior/api/schema";

const MINUTE_MS = 60 * 1000;
const HOUR_MS = 60 * MINUTE_MS;

export type SnoozeChoice = {
  label: string;
  short?: string;
  untilMs(nowMs: number): number;
};

function atLocalHour(nowMs: number, days: number, hour: number) {
  const date = new Date(nowMs);
  date.setDate(date.getDate() + days);
  date.setHours(hour, 0, 0, 0);
  return date.getTime();
}

function beforeDawn(nowMs: number): boolean {
  return new Date(nowMs).getHours() < 6;
}

function daysToMonday(nowMs: number): number {
  return (8 - new Date(nowMs).getDay()) % 7 || 7;
}

const snoozeChoices: readonly (SnoozeChoice & { beforeHour?: number })[] = [
  {
    label: "15 minutes",
    short: "15m",
    untilMs: (nowMs) => nowMs + 15 * MINUTE_MS,
  },
  {
    label: "30 minutes",
    short: "30m",
    untilMs: (nowMs) => nowMs + 30 * MINUTE_MS,
  },
  { label: "1 hour", short: "1h", untilMs: (nowMs) => nowMs + HOUR_MS },
  { label: "3 hours", short: "3h", untilMs: (nowMs) => nowMs + 3 * HOUR_MS },
  {
    beforeHour: 13,
    label: "This afternoon",
    untilMs: (nowMs) => atLocalHour(nowMs, 0, 14),
  },
  {
    beforeHour: 17,
    label: "This evening",
    untilMs: (nowMs) => atLocalHour(nowMs, 0, 18),
  },
  {
    label: "Tomorrow morning",
    untilMs: (nowMs) => atLocalHour(nowMs, beforeDawn(nowMs) ? 0 : 1, 9),
  },
  {
    label: "Next week",
    untilMs: (nowMs) =>
      atLocalHour(
        nowMs,
        beforeDawn(nowMs) && new Date(nowMs).getDay() === 1
          ? 0
          : daysToMonday(nowMs),
        9,
      ),
  },
];

export function snoozeChoicesAt(nowMs: number): SnoozeChoice[] {
  const hour = new Date(nowMs).getHours();
  return snoozeChoices.filter(
    (choice) => choice.beforeHour === undefined || hour < choice.beforeHour,
  );
}

export interface SnoozeEvents {
  events: readonly string[];
  phrases: Readonly<Record<string, string>>;
  resourceType: string;
}

export interface CustomSnoozeEnd {
  triggers: InboxSnoozeTrigger[];
  untilClosed?: true;
  untilMs: number | undefined;
}

export const SOMEDAY: CustomSnoozeEnd = {
  triggers: [],
  untilClosed: true,
  untilMs: undefined,
};

export interface EventSnooze {
  onSnooze(end: CustomSnoozeEnd): void;
  resolve: boolean;
  subject: SnoozeEvents | undefined;
}

export function eventSnoozeOf(
  items: readonly InboxItemPayload[],
  onSnooze: ((end: CustomSnoozeEnd) => void) | undefined,
): EventSnooze | undefined {
  if (!onSnooze || items.length === 0) return undefined;
  const resource = items[0]?.subject?.resource;
  const shared =
    resource &&
    items.every(
      (item) =>
        item.subject?.resource?.namespace === resource.namespace &&
        item.subject.resource.resourceType === resource.resourceType,
    );
  return {
    onSnooze,
    resolve: items.every((item) => item.canAct),
    subject: shared
      ? {
          events: resource.events,
          phrases: resource.phrases,
          resourceType: resource.resourceType,
        }
      : undefined,
  };
}
