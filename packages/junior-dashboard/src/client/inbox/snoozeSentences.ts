import type {
  InboxSnoozeWake,
  InboxViewerSnooze,
} from "@sentry/junior/api/schema";

import { eventLabel } from "../eventLabel";
import { formatRelativeTime, formatTime } from "../time";

export function sentenceCase(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function eventClause(
  eventType: string,
  phrase: string | undefined,
  resourceType: string,
  name: string,
): string {
  return phrase
    ? `${name} ${phrase}`
    : `${eventLabel(eventType, resourceType)} on ${name}`;
}

export function eventSentence(
  eventType: string,
  events: {
    phrases: Readonly<Record<string, string>>;
    resourceType: string;
  },
  name: string,
): string {
  const phrase = events.phrases[eventType];
  const clause = eventClause(eventType, phrase, events.resourceType, name);
  return phrase ? `When ${clause}` : sentenceCase(clause);
}

function resourceTypeOf(eventType: string): string {
  return eventType.split(".")[0] ?? eventType;
}

function wakeTime(wakeAtMs: number, nowMs: number): string {
  const sameDay =
    new Date(wakeAtMs).toDateString() === new Date(nowMs).toDateString();
  return formatTime(wakeAtMs, {
    hour: "2-digit",
    hourCycle: "h23",
    minute: "2-digit",
    ...(sameDay
      ? undefined
      : { day: "numeric", month: "short", weekday: "short" }),
  });
}

export function snoozeText(
  snooze: InboxViewerSnooze,
  nowMs = Date.now(),
): string {
  const events = snooze.events ?? [];
  const clauses = (outcome: "resolve" | "wake") =>
    events
      .filter((event) => event.outcome === outcome)
      .map((event) =>
        eventClause(
          event.eventType,
          event.phrase,
          resourceTypeOf(event.eventType),
          event.resource,
        ),
      );
  const wakes = [
    ...(snooze.wakeAt ? [wakeTime(Date.parse(snooze.wakeAt), nowMs)] : []),
    ...(snooze.untilSetTime ? ["a set time"] : []),
    ...clauses("wake"),
  ];
  const closes = clauses("resolve");
  return sentenceCase(
    [
      ...(snooze.untilClosed ? ["until it closes"] : []),
      ...(wakes.length > 0 ? [`until ${wakes.join(" or ")}`] : []),
      ...(closes.length > 0 ? [`closes when ${closes.join(" or ")}`] : []),
      `snoozed ${formatRelativeTime(snooze.snoozedAt)}`,
    ].join(" · "),
  );
}

export function wakeReasonText(wake: InboxSnoozeWake): string {
  if (wake.kind === "time") return "Woke: snooze time reached";
  return `Woke: ${eventClause(wake.eventType, wake.phrase, resourceTypeOf(wake.eventType), wake.resource)}`;
}
