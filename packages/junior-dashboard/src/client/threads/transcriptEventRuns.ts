import type { QueryClient } from "@tanstack/react-query";
import type {
  ThreadEventPage,
  ThreadReportEvent,
} from "@sentry/junior/api/schema";

export type EventRuns = readonly ThreadEventPage[];

export const AROUND_EVENTS = 300;
const SIDE_EVENTS = AROUND_EVENTS / 2;

const PAGE_EVENTS = 150;

const MAX_HELD_EVENTS = 5_000;

export type EventRead = {
  before?: number;
  after?: number;
  query: Record<string, string>;
};

export function eventRunsKey(threadId: string) {
  return ["conversation", threadId, "event-runs"] as const;
}

export function readEventRuns(
  queryClient: QueryClient,
  threadId: string,
): EventRuns {
  return queryClient.getQueryData(eventRunsKey(threadId)) ?? [];
}

export function holdEventPage(
  queryClient: QueryClient,
  threadId: string,
  page: ThreadEventPage,
  read?: EventRead,
) {
  queryClient.setQueryData<EventRuns>(eventRunsKey(threadId), (runs = []) =>
    joinEventPage(runs, page, read),
  );
}

export function runAt(
  runs: EventRuns,
  seq: number,
): ThreadEventPage | undefined {
  return runs.find((run) => firstSeq(run) <= seq && seq <= lastSeq(run));
}

export function nearestHeldSeq(
  runs: EventRuns,
  seq: number,
): number | undefined {
  const before = runs.filter((run) => lastSeq(run) < seq).at(-1);
  if (before) return lastSeq(before);
  const after = runs.find((run) => firstSeq(run) > seq);
  return after && firstSeq(after);
}

export function joinEventPage(
  runs: EventRuns,
  page: ThreadEventPage,
  read?: EventRead,
): EventRuns {
  const first = page.events[0]?.seq;
  const last = page.events.at(-1)?.seq;
  if (first === undefined || last === undefined) return runs;
  const joins = (run: ThreadEventPage) =>
    (firstSeq(run) <= last + 1 && first <= lastSeq(run) + 1) ||
    lastSeq(run) === read?.after ||
    firstSeq(run) === read?.before;
  const joined = mergeRuns([...runs.filter(joins), page]);
  const kept = [...runs.filter((run) => !joins(run)), joined].sort(
    (a, b) => firstSeq(a) - firstSeq(b),
  );
  return evictFarthest(kept, joined);
}

export function aroundReads(runs: EventRuns, seq: number): EventRead[] {
  const index = runs.findIndex(
    (run) => firstSeq(run) <= seq && seq <= lastSeq(run),
  );
  const run = runs[index];
  if (run) {
    const at = run.events.findIndex((event) => event.seq >= seq);
    const after = run.events.length - 1 - at;
    return [
      ...(at < SIDE_EVENTS ? earlierRead(run, runs[index - 1]) : []),
      ...(after < SIDE_EVENTS
        ? laterRead(run, runs[index + 1]?.events[0]?.seq)
        : []),
    ];
  }
  const previous = runs.filter((held) => lastSeq(held) < seq).at(-1);
  const next = runs.find((held) => firstSeq(held) > seq);
  if (previous?.nextCursor && seq - lastSeq(previous) <= AROUND_EVENTS) {
    return laterRead(
      previous,
      next && firstSeq(next),
      seq - lastSeq(previous) + SIDE_EVENTS,
    );
  }
  if (next?.previousCursor && firstSeq(next) - seq <= AROUND_EVENTS) {
    return earlierRead(next, previous, firstSeq(next) - seq + SIDE_EVENTS);
  }
  return [{ query: { event: String(seq), limit: String(AROUND_EVENTS) } }];
}

export function earlierRead(
  run: ThreadEventPage,
  previous: ThreadEventPage | undefined,
  want = PAGE_EVENTS,
): EventRead[] {
  if (!run.previousCursor) return [];
  const gap = previous ? firstSeq(run) - lastSeq(previous) - 1 : Infinity;
  const limit = Math.min(want, gap);
  return [
    {
      before: firstSeq(run),
      ...(previous && limit === gap ? { after: lastSeq(previous) } : undefined),
      query: { before: run.previousCursor, limit: String(limit) },
    },
  ];
}

export function laterRead(
  run: ThreadEventPage,
  nextFirstSeq: number | undefined,
  want = PAGE_EVENTS,
): EventRead[] {
  const last = lastSeq(run);
  if (!run.nextCursor) return [];
  const gap = nextFirstSeq === undefined ? Infinity : nextFirstSeq - last - 1;
  const limit = Math.min(want, gap);
  if (limit <= 0) return [];
  return [
    {
      after: last,
      ...(nextFirstSeq !== undefined && limit === gap
        ? { before: nextFirstSeq }
        : undefined),
      query: { after: run.nextCursor, limit: String(limit) },
    },
  ];
}

export function endRead(run: ThreadEventPage): EventRead {
  const last = lastSeq(run);
  return { after: last, query: { event: String(last), limit: "2" } };
}

function mergeRuns(runs: ThreadEventPage[]): ThreadEventPage {
  const events = new Map<number, ThreadReportEvent>();
  for (const run of runs) {
    for (const event of run.events) events.set(event.seq, event);
  }
  const earliest = runs.reduce((a, b) => (firstSeq(b) < firstSeq(a) ? b : a));
  const latest = runs.reduce((a, b) => (lastSeq(b) >= lastSeq(a) ? b : a));
  const newest = runs.at(-1)!;
  return {
    eventHistory: newest.eventHistory,
    events: [...events.values()].sort((a, b) => a.seq - b.seq),
    generatedAt: newest.generatedAt,
    ...(earliest.previousCursor
      ? { previousCursor: earliest.previousCursor }
      : undefined),
    ...(latest.nextCursor ? { nextCursor: latest.nextCursor } : undefined),
  };
}

function evictFarthest(
  runs: ThreadEventPage[],
  kept: ThreadEventPage,
): EventRuns {
  let held = runs.reduce((count, run) => count + run.events.length, 0);
  const middle = (run: ThreadEventPage) => (firstSeq(run) + lastSeq(run)) / 2;
  const left = [...runs];
  while (held > MAX_HELD_EVENTS && left.length > 1) {
    const farthest = left
      .filter((run) => run !== kept)
      .reduce((a, b) =>
        Math.abs(middle(b) - middle(kept)) > Math.abs(middle(a) - middle(kept))
          ? b
          : a,
      );
    left.splice(left.indexOf(farthest), 1);
    held -= farthest.events.length;
  }
  return left;
}

function firstSeq(run: ThreadEventPage): number {
  return run.events[0]?.seq ?? Infinity;
}

function lastSeq(run: ThreadEventPage): number {
  return run.events.at(-1)?.seq ?? -Infinity;
}
