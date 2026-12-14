import { type QueryClient, useQuery } from "@tanstack/react-query";
import { useEffect, useRef } from "react";
import {
  type Versions,
  VERSIONS_THREAD_LIMIT,
  versionsSchema,
} from "@sentry/junior/api/schema";

import {
  type ThreadSnapshot,
  threadDetailIsLive,
  threadDetailQueryKey,
} from "./threads/queries";
import { fetchDashboardJson } from "./http";
import { recordMovedVersions } from "./sentry";
import { INBOX_ITEMS_QUERY_KEY } from "./inbox/queries";
import { ARTIFACT_VERSIONS_QUERY_KEY } from "./threads/artifactVersions";
import { invalidateThreadFeeds } from "./threads/threadFeedCache";
import { invalidateMemberSpaces } from "./spaces/queries";

const VERSIONS_QUERY_KEY = ["dashboard", "versions"] as const;

const TAB_TOKENS = ["threads", "inboxItems", "spend"] as const;

const VERSIONS_POLL_MS = 5_000;

const AWAY_AFTER_MS = 5 * 60_000;

const AWAY_POLL_MS = 10_000;

const HIDDEN_POLL_MS = 60_000;

const READER_INPUT_EVENTS = [
  "focus",
  "keydown",
  "pointerdown",
  "pointermove",
  "touchstart",
  "wheel",
] as const;

function readerIsAway(lastInputAtMs: number) {
  return Date.now() - lastInputAtMs >= AWAY_AFTER_MS;
}

function movedFeedInputs(previous: string, next: string) {
  const before = new Set(previous.split(" "));
  return next
    .split(" ")
    .filter((part) => !before.has(part))
    .map((part) => part.split(":")[0] ?? part);
}

export function onScreenThreadIds(
  client: QueryClient,
  openConversationId: string | undefined,
) {
  const ids: string[] = [];
  for (const query of client.getQueryCache().findAll({
    queryKey: ["conversation"],
  })) {
    const [, threadId, read] = query.queryKey;
    if (typeof threadId !== "string" || read !== "detail") continue;
    const detail = client.getQueryData<ThreadSnapshot>(
      threadDetailQueryKey(threadId),
    );
    if (
      query.getObserversCount() === 0 ||
      !detail ||
      threadDetailIsLive(detail)
    ) {
      continue;
    }
    if (threadId === openConversationId) ids.unshift(threadId);
    else ids.push(threadId);
  }
  return ids.slice(0, VERSIONS_THREAD_LIMIT).sort();
}

function retryFailedDetails(client: QueryClient) {
  for (const query of client.getQueryCache().findAll({
    queryKey: ["conversation"],
  })) {
    const [, threadId, read] = query.queryKey;
    if (
      typeof threadId !== "string" ||
      read !== "detail" ||
      query.getObserversCount() === 0 ||
      query.state.status !== "error" ||
      query.state.fetchStatus === "fetching"
    ) {
      continue;
    }
    void client.invalidateQueries({
      exact: true,
      queryKey: threadDetailQueryKey(threadId),
    });
  }
}

function refreshChangedReads(
  client: QueryClient,
  previous: Versions | undefined,
  next: Versions,
  threadIds: readonly string[],
) {
  const moved = (field: (typeof TAB_TOKENS)[number]) =>
    previous !== undefined && previous[field] !== next[field];
  recordMovedVersions(
    TAB_TOKENS.filter(moved),
    previous && moved("threads")
      ? movedFeedInputs(previous.threads, next.threads)
      : [],
  );
  if (moved("threads") || moved("inboxItems")) {
    void invalidateThreadFeeds(client);
    void invalidateMemberSpaces(client);
  }
  if (moved("inboxItems")) {
    // oxlint-disable-next-line query-invalidation/no-broad-query-invalidation -- The token does not say which item moved, and each row reads its own item.
    void client.invalidateQueries({ queryKey: INBOX_ITEMS_QUERY_KEY });
  }
  if (moved("spend")) {
    void client.invalidateQueries({
      exact: true,
      queryKey: ["dashboard", "personal-spend"],
    });
  }
  let cardsMoved = false;
  for (const threadId of threadIds) {
    const detailKey = threadDetailQueryKey(threadId);
    const detail = client.getQueryState<ThreadSnapshot>(detailKey);
    if (
      !detail?.data ||
      detail.fetchStatus === "fetching" ||
      threadDetailIsLive(detail.data)
    ) {
      continue;
    }
    const token = detail.data.conversationVersion;
    if (token !== undefined && token !== next.threadDetails[threadId]) {
      void client.invalidateQueries({ exact: true, queryKey: detailKey });
      cardsMoved = true;
    }
  }
  if (cardsMoved) {
    // oxlint-disable-next-line query-invalidation/no-broad-query-invalidation -- A moved Conversation can link work that changed, such as a pull request that merged, and the cards of its links read live.
    void client.invalidateQueries({ queryKey: ["object-links"] });
    // oxlint-disable-next-line query-invalidation/no-broad-query-invalidation -- A moved Conversation can publish an artifact, and its dev preview panel reads the versions.
    void client.invalidateQueries({ queryKey: ARTIFACT_VERSIONS_QUERY_KEY });
  }
}

export function useVersionsPoll(
  threadId: string | undefined,
  enabled: boolean,
) {
  const lastInputAtMs = useRef(Date.now());
  // oxlint-disable-next-line @tanstack/query/exhaustive-deps
  const { refetch } = useQuery({
    enabled,
    queryKey: VERSIONS_QUERY_KEY,
    queryFn: async ({ client, signal }) => {
      const previous = client.getQueryData<Versions>(VERSIONS_QUERY_KEY);
      const threadIds = onScreenThreadIds(client, threadId);
      const next = await fetchDashboardJson(
        versionsSchema,
        threadIds.length
          ? `/api/versions?${new URLSearchParams({ threadIds: threadIds.join(",") })}`
          : "/api/versions",
        signal,
      );
      refreshChangedReads(client, previous, next, threadIds);
      retryFailedDetails(client);
      return next;
    },
    // oxlint-disable-next-line query-invalidation/no-refetch-interval -- The versions poll tells every other query when to refresh.
    refetchInterval: () =>
      document.visibilityState !== "visible"
        ? HIDDEN_POLL_MS
        : readerIsAway(lastInputAtMs.current)
          ? AWAY_POLL_MS
          : VERSIONS_POLL_MS,
    refetchIntervalInBackground: true,
    retry: false,
    staleTime: 0,
  });
  useEffect(() => {
    const onInput = () => {
      const returned = readerIsAway(lastInputAtMs.current);
      lastInputAtMs.current = Date.now();
      if (returned && enabled) void refetch();
    };
    for (const type of READER_INPUT_EVENTS) {
      window.addEventListener(type, onInput, { capture: true, passive: true });
    }
    return () => {
      for (const type of READER_INPUT_EVENTS) {
        window.removeEventListener(type, onInput, { capture: true });
      }
    };
  }, [enabled, refetch]);
}
