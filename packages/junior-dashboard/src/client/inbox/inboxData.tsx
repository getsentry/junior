import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import type { InboxItemPayload } from "@sentry/junior/api/schema";
import { isSpaceRoot } from "../spaces/spaceRoot";

import { needsViewer, statusIndicatorState } from "../threads/StatusIndicator";
import {
  attentionOrder,
  newestFirst,
  pinnedFirst,
} from "../threads/threadSections";
import { useInboxThreads } from "../threads/useInboxThreads";
import type { Thread } from "../types";
import { foldNotices, fyiRows, type InboxView } from "./inboxModel";
import { inboxCounts } from "./inboxCounts";
import { useLinkedInboxItems } from "./inboxListState";
import { useInboxSnoozes } from "./inboxSnoozes";
import {
  useLinkedThreadTitles,
  useInboxItemData,
  useInboxItemStates,
  useInboxItemsData,
} from "./queries";
import { useClosedByViewerInboxItemIds } from "./viewerItemActions";
import { useInboxCountData, scrollPages } from "./inboxQueries";
import {
  inboxBundles,
  itemUpForGrabs,
  type InboxBundle,
} from "./inboxItemFormat";
import { useInboxSweep } from "./useInboxSweep";

export type ThreadRow = {
  bundle?: InboxBundle;
  conversation?: Thread;
  threadId: string;
  time: string;
};

const activityAt = (conversation: Thread) =>
  conversation.lastMessageAt ?? conversation.lastProgressAt;

const IDLE_ROWS_LIMIT = 10;

function withRowsByTime(feedRows: ThreadRow[], rows: ThreadRow[]): ThreadRow[] {
  const pending = [...rows].sort(
    (left, right) => Date.parse(right.time) - Date.parse(left.time),
  );
  const merged: ThreadRow[] = [];
  for (const row of feedRows) {
    while (pending[0] && Date.parse(pending[0].time) > Date.parse(row.time))
      merged.push(pending.shift()!);
    merged.push(row);
  }
  return [...merged, ...pending];
}

type InboxData = ReturnType<typeof useBuildInboxData>;

const InboxDataContext = createContext<InboxData | null>(null);

export type InboxFeedPages = {
  failed: boolean;
  hasMore: boolean;
  loadingMore: boolean;
  loadMore(): void;
  retry(): void;
};

function useBuildInboxData(input: {
  conversations: Thread[];
  conversationsPending: boolean;
  feed: InboxFeedPages;
  signedIn: boolean;
}) {
  const { conversations, conversationsPending, feed, signedIn } = input;
  const { items: loaded, query: itemsQuery } = useInboxItemsData({
    enabled: signedIn,
    forViewer: true,
    sort: "waiting",
  });
  const [snoozedWanted, setSnoozedWanted] = useState(false);
  const readSnoozed = useCallback(() => setSnoozedWanted(true), []);
  const { items: snoozedItems, query: snoozedQuery } = useInboxItemsData({
    enabled: signedIn && snoozedWanted,
    forViewer: true,
    snoozed: true,
  });
  const {
    fetchNextPage: fetchNextSnoozed,
    hasNextPage: moreSnoozed,
    isError: snoozedFailed,
    isFetching: fetchingSnoozed,
    isPending: snoozedPending,
  } = snoozedQuery;
  useEffect(() => {
    if (moreSnoozed && !fetchingSnoozed && !snoozedFailed) {
      void fetchNextSnoozed();
    }
  }, [fetchNextSnoozed, fetchingSnoozed, moreSnoozed, snoozedFailed]);
  const snoozedLoaded = !snoozedPending && !snoozedFailed && !moreSnoozed;
  const snoozedItemIds = useMemo(
    () =>
      snoozedLoaded ? new Set(snoozedItems.map((item) => item.id)) : undefined,
    [snoozedItems, snoozedLoaded],
  );
  const snoozes = useInboxSnoozes({
    failed: snoozedFailed,
    itemIds: snoozedItemIds,
    itemsUpdatedAtMs: snoozedQuery.dataUpdatedAt,
    listUpdatedAtMs: itemsQuery.dataUpdatedAt,
  });
  const [linkedItems, setLinkedItems] = useLinkedInboxItems();
  const linkedId = linkedItems.open;
  const linked = useInboxItemData(linkedId).data;
  const includeItem = useCallback(
    (id: string) => setLinkedItems((current) => ({ ...current, open: id })),
    [setLinkedItems],
  );
  const [openRow, setOpenRow] = useState<readonly InboxItemPayload[]>([]);
  const holdOpenRow = useCallback(
    (items: readonly InboxItemPayload[]) =>
      setOpenRow((current) =>
        current.length === items.length &&
        current.every((item, index) => item === items[index])
          ? current
          : items,
      ),
    [],
  );
  const releaseHeld = useCallback(
    (id: string) =>
      setOpenRow((current) => current.filter((item) => item.id !== id)),
    [],
  );
  const [leaving, setLeaving] = useState<ReadonlyMap<string, InboxItemPayload>>(
    () => new Map(),
  );
  const holdLeaving = useCallback(
    (items: readonly InboxItemPayload[], held: boolean) =>
      setLeaving((current) => {
        const next = new Map(current);
        for (const item of items) {
          if (held) next.set(item.id, item);
          else next.delete(item.id);
        }
        return next;
      }),
    [],
  );
  const closing = useClosedByViewerInboxItemIds();
  const linkedAwake =
    linked?.status === "open" && snoozes.hidesItem(linked.id) === false;
  const read = useMemo(() => {
    const open = loaded.filter((item) => !closing.has(item.id));
    return linkedAwake &&
      linked &&
      !closing.has(linked.id) &&
      !open.some((item) => item.id === linked.id)
      ? [...open, linked]
      : open;
  }, [closing, linked, linkedAwake, loaded]);
  const includedExtra =
    linked !== undefined && !loaded.some((item) => item.id === linked.id);
  const missing = useMemo(
    () =>
      itemsQuery.data
        ? openRow.filter(
            (item) =>
              !read.some((open) => open.id === item.id) &&
              !closing.has(item.id) &&
              !leaving.has(item.id),
          )
        : [],
    [closing, itemsQuery.data, leaving, openRow, read],
  );
  const states = useInboxItemStates(missing.map((item) => item.id));
  const closedElsewhere = useMemo(
    () => missing.filter((_item, index) => states[index] === "closed"),
    [missing, states],
  );
  const list = useMemo(() => {
    const held = missing.flatMap((item, index) => {
      const state = states[index] ?? "pending";
      return state === "pending" || state === "closed" ? [item] : [state];
    });
    const shown = new Set([...read, ...held].map((item) => item.id));
    const left = [...leaving.values()].filter((item) => !shown.has(item.id));
    return held.length > 0 || left.length > 0
      ? [...read, ...held, ...left]
      : read;
  }, [leaving, missing, read, states]);
  const serverCounts = useInboxCountData(signedIn).data;
  const nowMs = Date.now();
  const sweeper = useInboxSweep();

  const conversationById = useMemo(
    () => new Map(conversations.map((c) => [c.id, c])),
    [conversations],
  );
  const missingIds = useMemo(
    () =>
      conversationsPending
        ? []
        : [
            ...new Set(
              list.flatMap((item) =>
                item.rootThreadId && !conversationById.has(item.rootThreadId)
                  ? [item.rootThreadId]
                  : [],
              ),
            ),
          ],
    [conversationById, conversationsPending, list],
  );
  const missingTitles = useLinkedThreadTitles(missingIds);
  const titleOf = (id: string | undefined) =>
    id === undefined
      ? undefined
      : (conversationById.get(id)?.displayTitle ??
        missingTitles[missingIds.indexOf(id)]);

  const snoozedIds = new Set(snoozedItems.map((item) => item.id));
  const { folded: foldedNotices, shown } = foldNotices(
    [
      ...new Map(
        [...list, ...snoozedItems].map((item) => [item.id, item]),
      ).values(),
    ].filter((item) => !sweeper.isSwept(item.id)),
  );
  const awake = shown.filter(
    (item) => !snoozedIds.has(item.id) && !snoozes.hides(item),
  );
  const isPinned = (threadId: string | undefined) =>
    Boolean(threadId && conversationById.get(threadId)?.pinnedAt);

  const todoRowsOf = (items: readonly InboxItemPayload[]) =>
    inboxBundles(
      items.filter((item) => item.kind === "action" && !itemUpForGrabs(item)),
    ).filter((bundle) => bundle.needsYou);
  const rowsOf = (keep: (item: InboxItemPayload) => boolean) => {
    const kept = awake.filter(keep);
    return {
      fyi: fyiRows(kept),
      grabs: inboxBundles(
        kept.filter((item) => item.kind === "action" && itemUpForGrabs(item)),
      ),
      todo: todoRowsOf(kept),
    };
  };
  const { fyi, grabs: grabRows, todo: todoRows } = rowsOf(() => true);
  const snoozedRows = inboxBundles(
    shown.filter((item) => snoozedIds.has(item.id) && !snoozes.waking(item.id)),
  );

  const rowsByTime = (all: InboxBundle[]) => {
    const bundles = all.flatMap((bundle) =>
      bundle.threadId ? [{ ...bundle, threadId: bundle.threadId }] : [],
    );
    const bundleByConversation = new Map(
      bundles.map((bundle) => [bundle.threadId, bundle]),
    );
    return withRowsByTime(
      newestFirst(conversations).map((conversation): ThreadRow => ({
        bundle: bundleByConversation.get(conversation.id),
        conversation,
        threadId: conversation.id,
        time: activityAt(conversation),
      })),
      bundles
        .filter((bundle) => !conversationById.has(bundle.threadId))
        .map((bundle): ThreadRow => ({
          bundle,
          threadId: bundle.threadId,
          time: bundle.newest.createdAt,
        })),
    );
  };
  const conversationRows = rowsByTime(inboxBundles(awake));

  const pinned = pinnedFirst(
    conversations.filter((conversation) => conversation.pinnedAt),
  );
  const inFlightRoot = (conversation: Thread) =>
    !conversation.parentThreadId && !isSpaceRoot(conversation);
  const inFlightPinned = pinned.filter(inFlightRoot);
  const busy = (conversation: Thread) => {
    const state = statusIndicatorState(conversation);
    return (
      needsViewer(state) ||
      state === "working" ||
      Boolean(conversation.watching)
    );
  };
  const busyRows = attentionOrder(
    conversations.filter(
      (conversation) =>
        inFlightRoot(conversation) &&
        busy(conversation) &&
        !conversation.pinnedAt,
    ),
  );
  const inFlight = [...inFlightPinned, ...busyRows];
  const inFlightIds = new Set(inFlight.map((conversation) => conversation.id));
  const idleRows = newestFirst(
    conversations.filter(
      (conversation) =>
        inFlightRoot(conversation) && !inFlightIds.has(conversation.id),
    ),
  ).slice(0, IDLE_ROWS_LIMIT);

  const onPage = closedElsewhere.length
    ? awake.filter((item) => !closedElsewhere.includes(item))
    : awake;
  const known = closedElsewhere.length
    ? list.filter((item) => !closedElsewhere.includes(item))
    : list;
  const todoCounts = inboxCounts({
    hasMore: itemsQuery.hasNextPage,
    known,
    loaded: itemsQuery.data ? loaded : undefined,
    server: serverCounts,
    todo: todoRowsOf(onPage).flatMap((row) => row.items),
  });
  const counts: Partial<Record<InboxView | "automations", number>> = {
    automations: serverCounts?.automations,
    inbox: todoCounts.all,
    snoozed: serverCounts?.snoozed,
  };

  return {
    awake,
    closedElsewhere,
    conversationById,
    conversationRows,
    conversationsLoaded: !conversationsPending,
    counts,
    feed,
    foldedNotices,
    fyiRows: fyi,
    holdLeaving,
    holdOpenRow,
    includedId: linkedId,
    includedExtra,
    includeItem,
    idleRows,
    inFlight,
    inFlightPinned,
    isPinned,
    itemPages: scrollPages(itemsQuery),
    itemsError: Boolean(itemsQuery.error && !itemsQuery.data),
    itemsLoaded: !signedIn || Boolean(itemsQuery.data),
    nowMs,
    pinned,
    releaseHeld,
    rowsOf,
    signedIn,
    snoozedRows,
    readSnoozed,
    snoozedRead: {
      failed: snoozedFailed,
      loaded: snoozedLoaded,
      loading: fetchingSnoozed,
      settled:
        !snoozedPending && !snoozedFailed && !moreSnoozed && !fetchingSnoozed,
      retry: () =>
        void (moreSnoozed ? fetchNextSnoozed() : snoozedQuery.refetch()),
    },
    snoozes,
    sweeper,
    titleOf,
    todoCount: todoCounts.all,
    todoCounts,
    todoRows,
    grabRows,
  };
}

export function InboxDataProvider(props: {
  children: ReactNode;
  signedIn: boolean;
}) {
  const { conversations, feed } = useInboxThreads();
  const value = useBuildInboxData({
    conversations,
    conversationsPending: feed.isPending,
    feed: scrollPages({
      fetchNextPage: () => void feed.fetchNextPage({ cancelRefetch: false }),
      hasNextPage: feed.hasNextPage,
      isFetchNextPageError: feed.isFetchNextPageError,
      isFetchingNextPage: feed.isFetchingNextPage,
    }),
    signedIn: props.signedIn,
  });
  return (
    <InboxDataContext.Provider value={value}>
      {props.children}
    </InboxDataContext.Provider>
  );
}

export function useInboxData(): InboxData {
  const value = useContext(InboxDataContext);
  if (!value) throw new Error("The Inbox requires InboxDataProvider");
  return value;
}
