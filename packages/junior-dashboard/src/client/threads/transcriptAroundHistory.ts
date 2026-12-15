import { useEffect, useMemo, useRef } from "react";
import {
  queryOptions,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import {
  threadEventPageSchema,
  type ThreadDetailReport,
  type ThreadEventPage,
  type ThreadReportEvent,
} from "@sentry/junior/api/schema";

import { fetchDashboardJson } from "../http";
import {
  buildUnreadThreadTranscript,
  threadHistoryVersion,
} from "./transcript";
import {
  THREAD_EVENT_PARAM,
  THREAD_MESSAGE_PARAM,
  THREAD_TURN_PARAM,
  messageEventSeq,
  parseThreadEventSeq,
  parseTranscriptRowHash,
  turnStartedEventSeq,
} from "./threadRoutes";
import {
  AROUND_EVENTS,
  aroundReads,
  earlierRead,
  endRead,
  eventRunsKey,
  holdEventPage,
  joinEventPage,
  nearestHeldSeq,
  laterRead,
  readEventRuns,
  runAt,
  type EventRead,
  type EventRuns,
} from "./transcriptEventRuns";

export type TranscriptHistory = {
  data: ThreadDetailReport | undefined;
  hasPreviousPage: boolean;
  historyError: Error | null;
  historyVersion: string;
  isLoadingPreviousPage: boolean;
  loadPreviousPage: () => void;
  newer?: {
    error: Error | null;
    load: () => void;
    loading: boolean;
    showLatest: () => void;
  };
};

export type HistoryStart =
  | { around: string }
  | { event: string }
  | { message: string }
  | { turn: string };

export function useHistoryAround(input: {
  threadId: string;
  detail: ThreadDetailReport | undefined;
  start?: HistoryStart;
  onShowLatest: () => void;
  onStartFailed?: () => void;
  startPage?: ThreadEventPage;
}):
  | (TranscriptHistory & {
      isPending: boolean;
      shownSeq: number | undefined;
    })
  | undefined {
  const { threadId, detail, onShowLatest, onStartFailed, start } = input;
  const startKey = start ? historyStartKey(start) : undefined;
  const queryClient = useQueryClient();
  const heldRuns = useQuery({
    initialData: NO_RUNS,
    queryFn: ({ client }) => readEventRuns(client, threadId),
    queryKey: eventRunsKey(threadId),
    staleTime: Infinity,
  }).data;
  const startPage = input.startPage;
  const runs = useMemo(
    () => (startPage ? joinEventPage(heldRuns, startPage) : heldRuns),
    [heldRuns, startPage],
  );
  useEffect(() => {
    if (startPage) holdEventPage(queryClient, threadId, startPage);
  }, [threadId, queryClient, startPage]);
  const latestEventsRef = useRef<ThreadReportEvent[]>([]);
  const latestEvents = useMemo(() => {
    const kept = keepLatestEvents(latestEventsRef.current, detail?.events);
    latestEventsRef.current = kept;
    return kept;
  }, [detail?.events]);
  const latestFirstSeq = latestEvents[0]?.seq;
  const startPageSeq = startPage?.events[0]?.seq;
  const heldSeq = start === undefined ? undefined : heldStartSeq(runs, start);
  const around = useQuery({
    ...aroundQuery(threadId, start ?? { around: "" }),
    enabled: Boolean(start),
    ...(startPageSeq !== undefined
      ? { initialData: { seq: startPageSeq } }
      : heldSeq !== undefined
        ? { initialData: { seq: heldSeq }, initialDataUpdatedAt: 0 }
        : undefined),
  });
  const aroundData = around.data;
  const shownSeq =
    aroundData && "seq" in aroundData ? aroundData.seq : undefined;
  const shownRunRef = useRef<{ key?: string; run?: ThreadEventPage }>({});
  const run =
    (shownSeq === undefined ? undefined : runAt(runs, shownSeq)) ??
    (aroundData && "page" in aroundData ? aroundData.page : undefined) ??
    (shownRunRef.current.key === startKey
      ? shownRunRef.current.run
      : undefined);
  shownRunRef.current = { key: startKey, run };
  const lost = Boolean(start && aroundData && !run && !around.isFetching);
  const refetchAround = around.refetch;
  useEffect(() => {
    if (lost) void refetchAround();
  }, [lost, refetchAround]);

  const readInto = (read: EventRead) =>
    readHeldPage(queryClient, threadId, read);
  const earlier = useMutation({ mutationFn: readInto, retry: false });
  const newer = useMutation({ mutationFn: readInto, retry: false });

  const joinedRef = useRef<string>(undefined);
  const reached = run ? reachesLatest(run, latestFirstSeq) : false;
  if (reached) joinedRef.current = startKey;
  const skipped =
    run !== undefined && !reached && joinedRef.current === startKey;
  useEffect(() => {
    if (skipped) onShowLatest();
  }, [onShowLatest, skipped]);
  const startFailed = Boolean(start && around.error && !run);
  useEffect(() => {
    if (startFailed) onStartFailed?.();
  }, [onStartFailed, startFailed]);
  const data = useMemo(
    () =>
      detail && run
        ? buildUnreadThreadTranscript(
            detail,
            [run],
            reached ? latestEvents : [],
          )
        : undefined,
    [detail, latestEvents, reached, run],
  );

  if (!start || skipped || startFailed) {
    return undefined;
  }

  const runIndex = run ? runs.indexOf(run) : -1;
  const loadNewer = () => {
    if (!run || newer.isPending) return;
    const next = runs[runIndex + 1]?.events[0]?.seq;
    const nextFirstSeq =
      next === undefined || latestFirstSeq === undefined
        ? (next ?? latestFirstSeq)
        : Math.min(next, latestFirstSeq);
    const [read] = run.nextCursor
      ? laterRead(run, nextFirstSeq)
      : [endRead(run)];
    if (read) newer.mutate(read);
  };
  return {
    data,
    hasPreviousPage: Boolean(run?.previousCursor),
    historyError: earlier.error,
    historyVersion: threadHistoryVersion(run ? [run] : []),
    isLoadingPreviousPage: earlier.isPending,
    isPending: !run,
    shownSeq,
    loadPreviousPage: () => {
      if (!run || earlier.isPending) return;
      const [read] = earlierRead(run, runs[runIndex - 1]);
      if (read) earlier.mutate(read);
    },
    ...(reached
      ? undefined
      : {
          newer: {
            error: newer.error,
            load: loadNewer,
            loading: newer.isPending,
            showLatest: onShowLatest,
          },
        }),
  };
}

const NO_RUNS: EventRuns = [];

function keepLatestEvents(
  kept: ThreadReportEvent[],
  events: ThreadReportEvent[] | undefined,
): ThreadReportEvent[] {
  const firstSeq = events?.[0]?.seq;
  const keptLastSeq = kept.at(-1)?.seq;
  if (!events || firstSeq === undefined) return kept;
  if (keptLastSeq === undefined || firstSeq > keptLastSeq + 1) return events;
  const slid = kept.filter((event) => event.seq < firstSeq);
  return slid.length ? [...slid, ...events] : events;
}

function reachesLatest(
  page: ThreadEventPage,
  latestFirstSeq: number | undefined,
): boolean {
  const lastSeq = page.events.at(-1)?.seq;
  if (lastSeq === undefined || latestFirstSeq === undefined) {
    return !page.nextCursor;
  }
  return lastSeq + 1 >= latestFirstSeq;
}

const AROUND_STALE_MS = 30_000;

export function prefetchHistoryAround(
  queryClient: QueryClient,
  threadId: string,
  start: HistoryStart,
): Promise<void> {
  return queryClient.prefetchQuery(aroundQuery(threadId, start));
}

export function holdsHistoryStart(
  queryClient: QueryClient,
  threadId: string,
  start: HistoryStart,
): boolean {
  return (
    heldStartSeq(readEventRuns(queryClient, threadId), start) !== undefined
  );
}

function heldStartSeq(
  runs: EventRuns,
  start: HistoryStart,
): number | undefined {
  const events = runs.flatMap((run) => run.events);
  const seq =
    "event" in start
      ? Number(start.event)
      : "message" in start
        ? messageEventSeq(events, start.message)
        : "turn" in start
          ? turnStartedEventSeq(events, start.turn)
          : undefined;
  return seq !== undefined && runAt(runs, seq) ? seq : undefined;
}

type AroundRow = { seq: number } | { page: ThreadEventPage };

function aroundQuery(threadId: string, start: HistoryStart) {
  return queryOptions({
    gcTime: AROUND_STALE_MS,
    queryFn: async ({ client }): Promise<AroundRow> => {
      const runs = readEventRuns(client, threadId);
      const seq =
        heldStartSeq(runs, start) ??
        ("event" in start ? Number(start.event) : undefined);
      if (seq === undefined) {
        const page = await readHeldPage(client, threadId, {
          query: { ...start, limit: String(AROUND_EVENTS) },
        });
        const found =
          "message" in start
            ? messageEventSeq(page.events, start.message)
            : "turn" in start
              ? turnStartedEventSeq(page.events, start.turn)
              : undefined;
        const shown = found ?? page.events[0]?.seq;
        return shown === undefined ? { page } : { seq: shown };
      }
      const readSides = ([first, second]: EventRead[]) =>
        Promise.all([
          first && readHeldPage(client, threadId, first),
          second && readHeldPage(client, threadId, second),
        ]);
      const firstReads = aroundReads(runs, seq);
      await readSides(firstReads);
      const held = readEventRuns(client, threadId);
      const nextReads = runAt(held, seq) ? [] : aroundReads(held, seq);
      if (JSON.stringify(nextReads) !== JSON.stringify(firstReads)) {
        await readSides(nextReads);
      }
      const read = readEventRuns(client, threadId);
      if (runAt(read, seq)) return { seq };
      const near = nearestHeldSeq(read, seq);
      if (near === undefined) throw new Error("No events around the start");
      return { seq: near };
    },
    queryKey: [
      "conversation",
      threadId,
      "around",
      historyStartKey(start),
      "row",
    ],
    retry: false,
    staleTime: AROUND_STALE_MS,
  });
}

function historyStartKey(start: HistoryStart): string | undefined {
  return Object.entries(start)[0]?.join(":");
}

function readHeldPage(
  queryClient: QueryClient,
  threadId: string,
  read: EventRead,
): Promise<ThreadEventPage> {
  const { after, before } = read.query;
  // oxlint-disable-next-line @tanstack/query/exhaustive-deps
  return queryClient.fetchQuery({
    gcTime: 0,
    queryFn: ({ signal }) =>
      readEventPage(threadId, read.query, signal).then((page) => {
        holdEventPage(queryClient, threadId, page, read);
        return page;
      }),
    queryKey: [
      "conversation",
      threadId,
      "event-read",
      after
        ? `after:${after}`
        : before
          ? `before:${before}`
          : new URLSearchParams(read.query).toString(),
    ],
    staleTime: 0,
  });
}

function readEventPage(
  threadId: string,
  query: Record<string, string>,
  signal?: AbortSignal,
): Promise<ThreadEventPage> {
  return fetchDashboardJson(
    threadEventPageSchema,
    `/api/threads/${encodeURIComponent(threadId)}/events?${new URLSearchParams(query)}`,
    signal,
  ).then((page) => {
    const { after, before } = query;
    if (
      (after && page.nextCursor === after) ||
      (before && page.previousCursor === before)
    ) {
      throw new Error("Thread history cursor did not advance");
    }
    return page;
  });
}

export type ThreadLink =
  | { event: number }
  | { message: string }
  | { turn: string };

export function readThreadLink(
  params: URLSearchParams,
  hash: string,
): ThreadLink | undefined {
  const turn = params.get(THREAD_TURN_PARAM);
  if (turn) return { turn };
  const event = parseThreadEventSeq(params.get(THREAD_EVENT_PARAM));
  if (event !== undefined) return { event };
  const message = params.get(THREAD_MESSAGE_PARAM);
  if (message) return { message };
  const row = parseTranscriptRowHash(hash);
  return row === undefined ? undefined : { event: row };
}

export function unheldLinkStart(
  events: readonly ThreadReportEvent[] | undefined,
  link: ThreadLink,
): HistoryStart | undefined {
  const seq =
    "event" in link
      ? link.event
      : "message" in link
        ? messageEventSeq(events, link.message)
        : turnStartedEventSeq(events, link.turn);
  const held =
    seq !== undefined &&
    events !== undefined &&
    seq >= (events[0]?.seq ?? Infinity) &&
    seq <= (events.at(-1)?.seq ?? -Infinity);
  if (held) return undefined;
  return "event" in link ? { event: String(link.event) } : link;
}
