import { threadTurnIsActive } from "./turnActivity";
import type {
  ThreadDetailReport,
  ThreadEventPage,
  ThreadReportEvent,
} from "@sentry/junior/api/schema";

export type ThreadHistoryPage = ThreadEventPage & {
  requestedBefore: string;
};

export function buildThreadTranscript(
  detail: ThreadDetailReport,
  historyPages: ThreadHistoryPage[],
): ThreadDetailReport {
  const restricted = restrictedTranscript(detail, historyPages);
  if (restricted) return restricted;
  if (historyPages.length === 0) return detail;

  return {
    ...detail,
    events: orderedEvents([
      ...historyPages.flatMap((page) => page.events),
      ...detail.events,
    ]),
    previousCursor:
      threadHistoryBridgeCursor(detail.previousCursor, historyPages) ??
      (historyPages.length
        ? oldestPreviousCursor(historyPages)
        : detail.previousCursor),
  };
}

export function buildUnreadThreadTranscript(
  detail: ThreadDetailReport,
  pages: ThreadEventPage[],
  latestEvents: ThreadReportEvent[],
): ThreadDetailReport {
  const restricted = restrictedTranscript(detail, pages);
  if (restricted) return restricted;
  return {
    ...detail,
    events: orderedEvents([
      ...pages.flatMap((page) => page.events),
      ...latestEvents,
    ]),
    previousCursor: oldestPreviousCursor(pages),
  };
}

export async function loadCompleteThreadTranscript(args: {
  detail: ThreadDetailReport;
  historyPages: ThreadHistoryPage[];
  readPage: (before: string) => Promise<ThreadEventPage>;
}): Promise<ThreadDetailReport> {
  const cachedPages = new Map(
    args.historyPages.map((page) => [page.requestedBefore, page]),
  );
  const pages: ThreadHistoryPage[] = [];
  const seenCursors = new Set<string>();
  let before = args.detail.previousCursor;

  while (before) {
    if (seenCursors.has(before)) {
      throw new Error("Thread history cursor did not advance");
    }
    seenCursors.add(before);

    const page =
      cachedPages.get(before) ??
      ({
        // oxlint-disable-next-line no-await-in-loop -- Each page gives the cursor of the next.
        ...(await args.readPage(before)),
        requestedBefore: before,
      } satisfies ThreadHistoryPage);
    pages.push(page);
    before = page.previousCursor;
  }

  return buildThreadTranscript(args.detail, pages);
}

export function threadHistoryVersion(pages: ThreadEventPage[]): string {
  const firstSeq = firstEventSeq(pages);
  return firstSeq === undefined ? "empty" : String(firstSeq);
}

export function nextThreadHistoryCursor(
  detailCursor: string | undefined,
  pages: ThreadHistoryPage[],
): string | undefined {
  return (
    threadHistoryBridgeCursor(detailCursor, pages) ??
    oldestPreviousCursor(pages)
  );
}

export function threadHistoryBridgeCursor(
  detailCursor: string | undefined,
  pages: ThreadHistoryPage[],
): string | undefined {
  if (!detailCursor) return undefined;

  const pagesByCursor = new Map(
    pages.map((page) => [page.requestedBefore, page]),
  );
  const chain = new Set<ThreadHistoryPage>();
  const seenCursors = new Set<string>();
  let cursor: string | undefined = detailCursor;

  while (cursor) {
    if (seenCursors.has(cursor)) return undefined;
    seenCursors.add(cursor);

    const page = pagesByCursor.get(cursor);
    if (!page) {
      return chain.size > 0 && chain.size === pages.length ? undefined : cursor;
    }
    chain.add(page);

    const chainStart = firstEventSeq(chain);
    const existingEnd = lastEventSeq(
      pages.filter((candidate) => !chain.has(candidate)),
    );
    if (
      chainStart !== undefined &&
      existingEnd !== undefined &&
      chainStart <= existingEnd + 1
    ) {
      return undefined;
    }

    cursor = page.previousCursor;
  }

  return undefined;
}

export function threadHistoryChanged(
  detail: ThreadDetailReport,
  historyPages: ThreadEventPage[],
): boolean {
  return historyPages.some(
    (page) => page.eventHistory.status !== detail.eventHistory.status,
  );
}

function firstEventSeq(pages: Iterable<ThreadEventPage>): number | undefined {
  let first: number | undefined;
  for (const page of pages) {
    const seq = page.events[0]?.seq;
    if (seq !== undefined && (first === undefined || seq < first)) first = seq;
  }
  return first;
}

function lastEventSeq(pages: Iterable<ThreadEventPage>): number | undefined {
  let last: number | undefined;
  for (const page of pages) {
    const seq = page.events.at(-1)?.seq;
    if (seq !== undefined && (last === undefined || seq > last)) last = seq;
  }
  return last;
}

function oldestPreviousCursor(pages: ThreadEventPage[]): string | undefined {
  let oldest: ThreadEventPage | undefined;
  for (const page of pages) {
    const seq = page.events[0]?.seq;
    const oldestSeq = oldest?.events[0]?.seq;
    if (seq !== undefined && (oldestSeq === undefined || seq < oldestSeq)) {
      oldest = page;
    }
  }
  return oldest?.previousCursor;
}

function orderedEvents(events: ThreadReportEvent[]): ThreadReportEvent[] {
  return [...new Map(events.map((event) => [event.seq, event])).values()].sort(
    (left, right) => left.seq - right.seq,
  );
}

function restrictedTranscript(
  detail: ThreadDetailReport,
  pages: ThreadEventPage[],
): ThreadDetailReport | undefined {
  if (detail.eventHistory.status !== "available") {
    return withoutModelUsage(detail);
  }
  const restrictedPage = pages.find(
    (page) => page.eventHistory.status !== "available",
  );
  if (!restrictedPage) return undefined;
  return withoutModelUsage({
    ...detail,
    eventHistory: restrictedPage.eventHistory,
    events: restrictedPage.events,
    previousCursor: restrictedPage.previousCursor,
  });
}

function withoutModelUsage(detail: ThreadDetailReport): ThreadDetailReport {
  const { modelUsage: _modelUsage, ...restricted } = detail;
  return restricted;
}

export function reuseThreadEventReferences(
  previous: ThreadDetailReport | undefined,
  next: ThreadDetailReport,
): ThreadDetailReport {
  if (!previous) return next;
  const events = sameThreadEventVersion(previous.events, next.events)
    ? previous.events
    : next.events;
  const annotations =
    JSON.stringify(previous.annotations) === JSON.stringify(next.annotations)
      ? previous.annotations
      : next.annotations;
  const authors =
    JSON.stringify(previous.authors) === JSON.stringify(next.authors)
      ? previous.authors
      : next.authors;
  if (
    events === next.events &&
    annotations === next.annotations &&
    authors === next.authors
  ) {
    return next;
  }
  return { ...next, events, annotations, authors };
}

function sameThreadEventVersion(
  previous: ThreadReportEvent[],
  next: ThreadReportEvent[],
): boolean {
  if (previous.length !== next.length) return false;
  for (let index = 0; index < previous.length; index += 1) {
    const left = previous[index]!;
    const right = next[index]!;
    if (left.seq !== right.seq || left.createdAt !== right.createdAt)
      return false;
    if (
      left.data.type === "message" &&
      right.data.type === "message" &&
      JSON.stringify(left.data.attachments) !==
        JSON.stringify(right.data.attachments)
    )
      return false;
  }
  return true;
}

export function threadIsResponding(
  detail: ThreadDetailReport | undefined,
): boolean {
  if (!detail || !threadTurnIsActive(detail)) return false;
  for (let index = detail.events.length - 1; index >= 0; index -= 1) {
    const data = detail.events[index]!.data;
    if (data.type === "turn_lifecycle") return data.state === "started";
  }
  return Boolean(detail.previousCursor);
}

export function threadShowsThinking(
  detail: {
    data: ThreadDetailReport | undefined;
    inlineMessages: readonly unknown[];
  },
  answerAwaitsTurn: boolean,
): boolean {
  return (
    threadIsResponding(detail.data) ||
    detail.inlineMessages.length > 0 ||
    answerAwaitsTurn
  );
}
