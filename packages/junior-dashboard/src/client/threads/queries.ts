import { threadTurnIsActive } from "./turnActivity";
import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import * as z from "zod";
import {
  type QueryClient,
  queryOptions,
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  ThreadDetailReport,
  ThreadEventPage,
  ThreadPendingMessagesReport,
} from "@sentry/junior/api/schema";
import {
  THREAD_DETAIL_VERSION_HEADER,
  CONVERSATION_VERSION_HEADER,
  webMessageId,
  cancelThreadPendingMessagesResponseSchema,
  threadDetailReportSchema,
  threadDetailWithMailboxReportSchema,
  threadEventPageSchema,
  threadUnchangedDetailWithMailboxSchema,
  steerThreadPendingMessagesResponseSchema,
  stopThreadTurnResponseSchema,
} from "@sentry/junior/api/schema";

import { postWebMessage } from "./attachmentUploads";
import type { ArtifactComments } from "@sentry/junior/api/schema";
import {
  threadFeedCacheRows,
  mapThreadFeedCache,
  type ThreadFeedCache,
  invalidateThreadFeeds,
} from "./threadFeedCache";
import { readResponseJson } from "../sentry";
import { DashboardApiError, del, fetchDashboardJson, post } from "../http";
import { readRevalidated } from "../revalidation";
import {
  threadOutboxMessageForSubmit,
  threadOutboxQueryKey,
  failThreadOutboxMessage,
  mergeThreadMailboxMessages,
  outboxActorIdentity,
  acceptThreadOutboxMessage,
  reuseThreadMailboxMessages,
  settleThreadOutboxMessages,
  splitInlineMailboxMessages,
  upsertThreadOutboxMessage,
  type ThreadMailboxMessage,
  type ThreadOutboxMessage,
} from "./threadOutbox";
import { refreshSideReadsOnChange } from "./threadSideReads";
import {
  buildThreadTranscript,
  threadHistoryBridgeCursor,
  threadHistoryChanged,
  threadHistoryVersion,
  loadCompleteThreadTranscript,
  nextThreadHistoryCursor,
  reuseThreadEventReferences,
  type ThreadHistoryPage,
} from "./transcript";

export function threadDetailQueryKey(threadId: string | undefined) {
  return ["conversation", threadId, "detail"] as const;
}

export function threadReadScope(threadId: string) {
  return { id: `conversation:${threadId}:read` };
}

const FAST_POLL_INTERVAL_MS = 500;
const FAST_POLL_WINDOW_MS = 6_000;

export type ThreadSnapshot = ThreadDetailReport & {
  mailbox?: ThreadPendingMessagesReport;
  mailboxReadAtMs?: number;
  detailEtag?: string;
  conversationVersion?: string;
  prefetchedAtMs?: number;
};

const PREFETCH_OPEN_WINDOW_MS = 30_000;

function dropPrefetchMark(client: QueryClient, threadId: string) {
  const key = threadDetailQueryKey(threadId);
  const state = client.getQueryState<ThreadSnapshot>(key);
  if (!state?.data?.prefetchedAtMs) return;
  const { prefetchedAtMs: _prefetchedAtMs, ...rest } = state.data;
  client.setQueryData<ThreadSnapshot>(key, rest, {
    updatedAt: state.dataUpdatedAt,
  });
}

function isOpenPrefetch(snapshot: ThreadSnapshot | undefined) {
  return Boolean(
    snapshot?.prefetchedAtMs &&
    Date.now() - snapshot.prefetchedAtMs < PREFETCH_OPEN_WINDOW_MS,
  );
}

export function threadDetailIsLive(
  snapshot: ThreadSnapshot | undefined,
): boolean {
  return (
    threadTurnIsActive(snapshot) ||
    Boolean(snapshot?.mailbox?.messages.length) ||
    Boolean(snapshot?.mailbox?.authorization)
  );
}

export function threadDetailQueryOptions(
  threadId: string | undefined,
  options?: {
    awaitingMessage?: boolean;
    fastPollUntilMs?: number | undefined;
    unreadPage?: boolean;
  },
) {
  // oxlint-disable-next-line @tanstack/query/exhaustive-deps
  return queryOptions({
    enabled: Boolean(threadId),
    queryKey: threadDetailQueryKey(threadId),
    queryFn: async ({ signal, client }) => {
      const previous = client.getQueryData<ThreadSnapshot>(
        threadDetailQueryKey(threadId),
      );
      const next = await readThreadData(threadId!, signal, previous, {
        mailbox: true,
        unreadPage: options?.unreadPage,
      });
      refreshSideReadsOnChange(client, threadId!, previous, next);
      return next;
    },
    structuralSharing: (previous, next) => {
      if (!next || typeof next !== "object") return next;
      if (!previous || typeof previous !== "object") return next;
      return keepLatestReadPosition(
        previous as ThreadSnapshot,
        reuseThreadEventReferences(
          previous as ThreadSnapshot,
          next as ThreadSnapshot,
        ),
      );
    },
    // oxlint-disable-next-line query-invalidation/no-refetch-interval -- The open Conversation polls fast while a reply streams in.
    refetchInterval: (query) =>
      options?.fastPollUntilMs && Date.now() < options.fastPollUntilMs
        ? FAST_POLL_INTERVAL_MS
        : options?.awaitingMessage || threadDetailIsLive(query.state.data)
          ? 2_000
          : false,
    retry: false,
  });
}

function keepLatestReadPosition(
  previous: ThreadSnapshot,
  next: ThreadSnapshot,
): ThreadSnapshot {
  const kept = previous.readPosition;
  if (!kept) return next;
  if ((next.readPosition?.lastReadSeq ?? -1) >= kept.lastReadSeq) return next;
  const { unreadCursor: _olderCursor, unreadPage: _olderPage, ...rest } = next;
  return {
    ...rest,
    readPosition: kept,
    ...(previous.unreadCursor
      ? { unreadCursor: previous.unreadCursor, unreadPage: previous.unreadPage }
      : undefined),
  };
}

export function useCreateThread() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: {
      idempotencyKey: string;
      message: string;
      files?: File[] | undefined;
      visibility?: "private" | "public";
    }) => postWebMessage("/api/threads", args),
    onSuccess: (accepted, args) => {
      queryClient.setQueryData<ThreadOutboxMessage[]>(
        threadOutboxQueryKey(accepted.threadId),
        (current) =>
          upsertThreadOutboxMessage(current, {
            ...threadOutboxMessageForSubmit({
              ...args,
              actorIdentity: outboxActorIdentity(queryClient),
              inline: true,
              messageId: accepted.messageId,
            }),
            acceptedAtMs: Date.now(),
            status: "accepted",
          }),
      );
      void invalidateThreadFeeds(queryClient);
      void queryClient.invalidateQueries({
        exact: true,
        queryKey: threadDetailQueryKey(accepted.threadId),
      });
    },
  });
}

export function useAppendThreadMessage(threadId: string) {
  const queryClient = useQueryClient();
  const outboxQueryKey = threadOutboxQueryKey(threadId);
  return useMutation({
    mutationFn: ({
      inline: _inline,
      ...body
    }: {
      idempotencyKey: string;
      inline?: boolean;
      message: string;
      files?: File[] | undefined;
      artifactComments?: ArtifactComments | undefined;
    }) =>
      postWebMessage(
        `/api/threads/${encodeURIComponent(threadId)}/messages`,
        body,
        threadId,
      ),
    onMutate: async (args) => {
      const messageId = await webMessageId({
        threadId,
        idempotencyKey: args.idempotencyKey,
      });
      const optimistic = threadOutboxMessageForSubmit({
        ...args,
        actorIdentity: outboxActorIdentity(queryClient),
        messageId,
      });
      queryClient.setQueryData<ThreadOutboxMessage[]>(
        outboxQueryKey,
        (current) => upsertThreadOutboxMessage(current, optimistic),
      );
    },
    onError: (_error, args) => {
      queryClient.setQueryData<ThreadOutboxMessage[]>(
        outboxQueryKey,
        (current) => failThreadOutboxMessage(current, args.idempotencyKey),
      );
    },
    onSuccess: (accepted, args) => {
      queryClient.setQueryData<ThreadOutboxMessage[]>(
        outboxQueryKey,
        (current) =>
          acceptThreadOutboxMessage(
            current,
            args.idempotencyKey,
            accepted.messageId,
          ),
      );
      void invalidateThreadFeeds(queryClient);
      void queryClient.invalidateQueries({
        exact: true,
        queryKey: threadDetailQueryKey(threadId),
      });
    },
  });
}

export function useCancelThreadPendingMessages(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: {
      inboundMessageIds: string[];
      receivedBefore: string;
    }) =>
      del(
        cancelThreadPendingMessagesResponseSchema,
        `/api/threads/${encodeURIComponent(threadId)}/queued-messages`,
        args,
      ),
    onMutate: async (args) => {
      await queryClient.cancelQueries({
        exact: true,
        queryKey: threadDetailQueryKey(threadId),
      });
      const previousPending = queryClient.getQueryData<ThreadSnapshot>(
        threadDetailQueryKey(threadId),
      );
      if (previousPending?.mailbox) {
        queryClient.setQueryData<ThreadSnapshot>(
          threadDetailQueryKey(threadId),
          {
            ...previousPending,
            mailbox: {
              ...previousPending.mailbox,
              messages: previousPending.mailbox.messages.filter(
                (message) =>
                  !args.inboundMessageIds.includes(message.inboundMessageId),
              ),
            },
          },
        );
      }
      return { previousPending };
    },
    onError: (_error, _args, context) => {
      if (context?.previousPending) {
        queryClient.setQueryData<ThreadSnapshot>(
          threadDetailQueryKey(threadId),
          (current) =>
            current
              ? { ...current, mailbox: context.previousPending?.mailbox }
              : current,
        );
      }
    },
    onSettled: () => {
      void invalidateThreadFeeds(queryClient);
      void queryClient.invalidateQueries({
        exact: true,
        queryKey: threadDetailQueryKey(threadId),
      });
    },
  });
}

export function useSteerThreadPendingMessages(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (args: { inboundMessageIds: string[] }) =>
      post(
        steerThreadPendingMessagesResponseSchema,
        `/api/threads/${encodeURIComponent(threadId)}/queued-messages/steer`,
        args,
      ),
    onSuccess: async (result) => {
      const steered = new Set(result.steeredInboundMessageIds);
      if (steered.size === 0) return;
      await queryClient.cancelQueries({
        exact: true,
        queryKey: threadDetailQueryKey(threadId),
      });
      queryClient.setQueryData<ThreadSnapshot>(
        threadDetailQueryKey(threadId),
        (current) =>
          current?.mailbox
            ? {
                ...current,
                mailbox: {
                  ...current.mailbox,
                  messages: current.mailbox.messages.map((message) =>
                    steered.has(message.inboundMessageId)
                      ? { ...message, delivery: "interrupt" as const }
                      : message,
                  ),
                },
              }
            : current,
      );
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({
        exact: true,
        queryKey: threadDetailQueryKey(threadId),
      });
    },
  });
}

function stoppedMessageIdsQueryKey(threadId: string | undefined) {
  return ["conversation", threadId, "stopped-messages"] as const;
}

export function useStopThreadTurn(threadId: string) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      post(
        stopThreadTurnResponseSchema,
        `/api/threads/${encodeURIComponent(threadId)}/stop`,
        {},
      ),
    onSuccess: (result) => {
      const stopped = result.stoppedInboundMessageIds;
      if (!stopped.length) return;
      queryClient.setQueryData<readonly string[]>(
        stoppedMessageIdsQueryKey(threadId),
        (current) => [...(current ?? []), ...stopped],
      );
      queryClient.setQueryData<ThreadOutboxMessage[]>(
        threadOutboxQueryKey(threadId),
        (current) =>
          current?.filter((message) => !stopped.includes(message.messageId)),
      );
    },
    onSettled: async () => {
      await queryClient.invalidateQueries({
        exact: true,
        queryKey: threadDetailQueryKey(threadId),
      });
    },
  });
}

export type ThreadData = ReturnType<typeof useThreadData>;

export function useThreadData(
  threadId: string | undefined,
  options?: {
    unreadPageAtOpen?: boolean;
  },
) {
  const queryClient = useQueryClient();
  const startVisit = () => {
    const prefetched = isOpenPrefetch(
      queryClient.getQueryData<ThreadSnapshot>(threadDetailQueryKey(threadId)),
    );
    return { threadId, fetched: prefetched, prefetched };
  };
  const [visit, setVisit] = useState(startVisit);
  if (visit.threadId !== threadId) {
    setVisit(startVisit());
  }
  const fetchedAtOpen = visit.threadId === threadId && visit.fetched;
  const openedFromPrefetch = visit.threadId === threadId && visit.prefetched;
  const outbox = useQuery({
    enabled: Boolean(threadId),
    queryFn: async (): Promise<ThreadOutboxMessage[]> =>
      queryClient.getQueryData<ThreadOutboxMessage[]>(
        threadOutboxQueryKey(threadId),
      ) ?? [],
    queryKey: threadOutboxQueryKey(threadId),
    initialData: [],
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const stoppedMessageIds = useQuery({
    enabled: Boolean(threadId),
    queryFn: async (): Promise<readonly string[]> =>
      queryClient.getQueryData<readonly string[]>(
        stoppedMessageIdsQueryKey(threadId),
      ) ?? [],
    queryKey: stoppedMessageIdsQueryKey(threadId),
    initialData: [],
    staleTime: Infinity,
    gcTime: Infinity,
  });
  const awaitingRows = outbox.data.filter(
    (message) => message.status !== "failed",
  );
  const latestSendAtMs = Math.max(
    0,
    ...awaitingRows.map((message) => Date.parse(message.createdAt)),
  );
  const detail = useQuery({
    ...threadDetailQueryOptions(threadId, {
      awaitingMessage: awaitingRows.length > 0,
      fastPollUntilMs: latestSendAtMs
        ? latestSendAtMs + FAST_POLL_WINDOW_MS
        : undefined,
      unreadPage: Boolean(options?.unreadPageAtOpen) && !fetchedAtOpen,
    }),
  });
  const refetchDetail = detail.refetch;
  useEffect(() => {
    if (!threadId) return;
    void refetchDetail({ cancelRefetch: false });
    return () => dropPrefetchMark(queryClient, threadId);
  }, [threadId, queryClient, refetchDetail]);
  if (!fetchedAtOpen && detail.isFetchedAfterMount && !detail.isFetching) {
    setVisit({ threadId, fetched: true, prefetched: openedFromPrefetch });
  }
  const deferredDetail = useDeferredValue(detail.data);
  const detailData =
    deferredDetail && deferredDetail.threadId === threadId
      ? deferredDetail
      : detail.data;
  const mailbox = detailData?.mailbox;
  useEffect(() => {
    if (!mailbox || !detailData) return;
    queryClient.setQueryData<ThreadOutboxMessage[]>(
      threadOutboxQueryKey(threadId),
      (current) =>
        current &&
        settleThreadOutboxMessages(current, {
          events: detailData.events,
          mailboxReadAtMs: detailData.mailboxReadAtMs,
          queued: mailbox.messages,
        }),
    );
  }, [threadId, detailData, mailbox, outbox.data, queryClient]);
  const displayTitle = detail.data?.displayTitle;
  const detailUpdatedAt = detail.dataUpdatedAt;
  useEffect(() => {
    if (!threadId || !displayTitle) return;
    const feeds = queryClient
      .getQueryCache()
      .findAll({ queryKey: ["dashboard", "conversations"] });
    for (const query of feeds) {
      const feed = query.state.data as ThreadFeedCache | undefined;
      if (!feed || query.state.dataUpdatedAt > detailUpdatedAt) continue;
      const stale = threadFeedCacheRows(feed).some(
        (conversation) =>
          conversation.threadId === threadId &&
          conversation.displayTitle !== displayTitle,
      );
      if (!stale) continue;
      queryClient.setQueryData<ThreadFeedCache>(
        query.queryKey,
        mapThreadFeedCache(feed, (conversations) =>
          conversations.map((conversation) =>
            conversation.threadId === threadId
              ? { ...conversation, displayTitle }
              : conversation,
          ),
        ),
      );
    }
  }, [threadId, detailUpdatedAt, displayTitle, queryClient]);
  const historyStatus = detailData?.eventHistory.status;
  const historyQueryKey = useMemo(
    () => ["conversation", threadId, "history", historyStatus] as const,
    [threadId, historyStatus],
  );
  const history = useInfiniteQuery({
    enabled: false,
    queryKey: historyQueryKey,
    queryFn: async ({ pageParam, signal }): Promise<ThreadHistoryPage> => ({
      ...(await readThreadEvents(threadId!, pageParam, signal)),
      requestedBefore: pageParam,
    }),
    initialPageParam: detailData?.previousCursor ?? "",
    getNextPageParam: (_page, pages) =>
      nextThreadHistoryCursor(detailData?.previousCursor, pages),
    retry: false,
  });

  const historyPages = history.data?.pages;
  const data = useMemo(
    () =>
      detailData
        ? buildThreadTranscript(detailData, historyPages ?? [])
        : undefined,
    [detailData, historyPages],
  );
  const pendingMessagesRef = useRef<ThreadMailboxMessage[] | undefined>(
    undefined,
  );
  const inlineMessagesRef = useRef<ThreadMailboxMessage[] | undefined>(
    undefined,
  );
  const { inlineMessages, pendingMessages } = useMemo(() => {
    const stopped = stoppedMessageIds.data;
    const server = stopped.length
      ? mailbox?.messages.filter(
          (message) => !stopped.includes(message.inboundMessageId),
        )
      : mailbox?.messages;
    const local = stopped.length
      ? outbox.data.filter((message) => !stopped.includes(message.messageId))
      : outbox.data;
    const split = splitInlineMailboxMessages(
      mergeThreadMailboxMessages(server, local),
      server,
      local,
    );
    const queued = reuseThreadMailboxMessages(
      pendingMessagesRef.current,
      split.queued,
    );
    const inline = reuseThreadMailboxMessages(
      inlineMessagesRef.current,
      split.inline,
    );
    pendingMessagesRef.current = queued;
    inlineMessagesRef.current = inline;
    return { inlineMessages: inline, pendingMessages: queued };
  }, [outbox.data, mailbox?.messages, stoppedMessageIds.data]);
  const invalidHistoryCursor = isInvalidCursorError(history.error);
  const shouldRefreshDetail = Boolean(
    detailData &&
    (threadHistoryChanged(detailData, historyPages ?? []) ||
      invalidHistoryCursor),
  );
  const historyError = invalidHistoryCursor ? null : history.error;
  const historyNeedsReconciliation = Boolean(
    detailData?.previousCursor &&
    history.data &&
    threadHistoryBridgeCursor(detailData.previousCursor, history.data.pages) &&
    !shouldRefreshDetail &&
    !history.error &&
    !history.isFetchingNextPage,
  );
  const isLoadingPreviousPage =
    history.isFetchingNextPage || historyNeedsReconciliation;

  useEffect(() => {
    if (shouldRefreshDetail) void refetchDetail();
  }, [refetchDetail, shouldRefreshDetail]);

  useEffect(() => {
    if (invalidHistoryCursor) {
      void queryClient.resetQueries({
        exact: true,
        queryKey: historyQueryKey,
      });
    }
  }, [historyQueryKey, invalidHistoryCursor, queryClient]);

  const fetchNextHistoryPage = history.fetchNextPage;
  useEffect(() => {
    if (historyNeedsReconciliation) {
      void fetchNextHistoryPage({ cancelRefetch: false });
    }
  }, [fetchNextHistoryPage, historyNeedsReconciliation]);

  return {
    data,
    latest: detail.data,
    snapshot: detailData,
    error: detail.error,
    historyError,
    historyVersion: threadHistoryVersion(historyPages ?? []),
    hasPreviousPage: history.data
      ? history.hasNextPage
      : Boolean(detailData?.previousCursor),
    isPending: detail.isPending,
    fetchedAtOpen,
    fetchedDetail:
      openedFromPrefetch || (detail.isFetchedAfterMount && !detail.isFetching)
        ? detail.data
        : undefined,
    isLoadingPreviousPage,
    pendingAuthorization: mailbox?.authorization,
    pendingGeneratedAt: mailbox?.generatedAt,
    inlineMessages,
    pendingMessages,
    loadCompleteTranscript: () => {
      if (!threadId || !detailData) {
        throw new Error("Cannot load a thread without an id");
      }
      return loadCompleteThreadTranscript({
        detail: detailData,
        historyPages: history.data?.pages ?? [],
        readPage: (before) => readThreadEvents(threadId, before),
      });
    },
    loadPreviousPage: () => {
      const hasPreviousPage = history.data
        ? history.hasNextPage
        : Boolean(detailData?.previousCursor);
      if (threadId && hasPreviousPage) {
        void history.fetchNextPage({ cancelRefetch: false });
      }
    },
  };
}

export async function readThreadData(
  threadId: string,
  signal?: AbortSignal,
  previous?: ThreadSnapshot,
  options?: {
    mailbox?: boolean;
    unreadPage?: boolean | undefined;
  },
): Promise<ThreadSnapshot> {
  const query = new URLSearchParams();
  if (options?.unreadPage) query.set("unreadPage", "true");
  if (options?.mailbox) query.set("mailbox", "true");
  const after = options?.unreadPage ? undefined : previous?.appendCursor;
  if (after) query.set("after", after);
  const search = query.size ? `?${query}` : "";
  const mailboxReadAtMs = Date.now();
  return readRevalidated(
    {
      header: THREAD_DETAIL_VERSION_HEADER,
      path: `/api/threads/${encodeURIComponent(threadId)}${search}`,
      signal,
    },
    previous && { data: previous, version: previous.detailEtag },
    async (response, detailEtag) => {
      const tokens = {
        conversationVersion:
          response.headers.get(CONVERSATION_VERSION_HEADER) ?? undefined,
        detailEtag,
      };
      if (!options?.mailbox) {
        return {
          ...withCachedEvents(
            await readResponseJson(response, threadDetailReportSchema),
            previous,
          ),
          ...tokens,
        };
      }
      const report = await readResponseJson(
        response,
        z.union([
          threadUnchangedDetailWithMailboxSchema,
          threadDetailWithMailboxReportSchema,
        ]),
      );
      if (!("unchanged" in report)) {
        return {
          ...withCachedEvents(report, previous),
          ...tokens,
          mailboxReadAtMs,
        };
      }
      if (!previous) throw new Error("Unchanged detail without a cached copy");
      return { ...previous, mailbox: report.mailbox, mailboxReadAtMs };
    },
  );
}

function withCachedEvents(
  report: ThreadSnapshot,
  previous: ThreadSnapshot | undefined,
): ThreadSnapshot {
  if (!report.appended) return report;
  if (!previous) throw new Error("Appended detail without a cached copy");
  const { appended: _appended, ...rest } = report;
  const lastSeq = previous.events.at(-1)?.seq ?? -1;
  const firstSeq = previous.events[0]?.seq;
  const behind =
    rest.readPosition !== undefined &&
    firstSeq !== undefined &&
    rest.readPosition.lastReadSeq + 1 < firstSeq;
  return {
    ...rest,
    events: [
      ...previous.events,
      ...report.events.filter((event) => event.seq > lastSeq),
    ],
    ...(previous.previousCursor
      ? { previousCursor: previous.previousCursor }
      : undefined),
    ...(behind && previous.unreadCursor
      ? { unreadCursor: previous.unreadCursor, unreadPage: previous.unreadPage }
      : undefined),
  };
}

export function readThreadEvents(
  threadId: string,
  before: string,
  signal?: AbortSignal,
): Promise<ThreadEventPage> {
  const query = new URLSearchParams({ before });
  return fetchDashboardJson(
    threadEventPageSchema,
    `/api/threads/${encodeURIComponent(threadId)}/events?${query}`,
    signal,
  ).then((page) => {
    if (page.previousCursor === before) {
      throw new Error("Thread history cursor did not advance");
    }
    return page;
  });
}

function isInvalidCursorError(error: Error | null): boolean {
  return error instanceof DashboardApiError && error.status === 400;
}
