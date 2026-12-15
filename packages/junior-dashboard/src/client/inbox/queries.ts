import { useEffect, useMemo, useRef } from "react";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useQueries,
  useQuery,
  useQueryClient,
  type InfiniteData,
  type Mutation,
  type QueryClient,
  type QueryKey,
} from "@tanstack/react-query";
import {
  inboxItemQuestion,
  inboxItemActionSchema,
  inboxItemCountSchema,
  inboxItemListSchema,
  inboxItemSchema,
  inboxItemWaitingThreadsSchema,
  type InboxItemActionBody,
  type InboxItemPayload,
} from "@sentry/junior/api/schema";
import * as z from "zod";

import { threadDetailQueryKey } from "../threads/queries";
import { threadUrl } from "../threads/threadRoutes";
import { clearAnswerDraft } from "../components/answerDrafts";
import { threadSideReadQueryKey } from "../threads/threadSideReads";
import { sameTypeCard, useListedObjects } from "../display-text/DisplayText";
import { DashboardApiError, post } from "../http";
import {
  revalidatedJsonQuery,
  revalidatedPageQuery,
  withoutVersion,
  type ContentVersioned,
} from "../revalidation";
import { itemThreadId, itemNeedsViewer } from "./inboxItemFormat";
import { isCodeChangeItem } from "./inboxModel";

type InboxItemCount = z.output<typeof inboxItemCountSchema>;
type InboxItemList = z.output<typeof inboxItemListSchema>;

export const INBOX_ITEMS_QUERY_KEY = ["dashboard", "inbox-items"] as const;

type InboxItemListFilters = {
  automationAlerts?: boolean;
  closed?: boolean;
  threadId?: string;
  enabled?: boolean;
  forViewer?: boolean;
  q?: string;
  snoozed?: boolean;
  sort?: "waiting";
};

function inboxItemListSearch(filters: InboxItemListFilters) {
  const params = new URLSearchParams();
  if (filters.threadId) {
    params.set("threadId", filters.threadId);
  }
  if (filters.forViewer) params.set("for", "viewer");
  if (filters.automationAlerts) params.set("owner", "automation");
  if (filters.q) params.set("q", filters.q);
  if (filters.snoozed) params.set("snoozed", "true");
  if (filters.sort) params.set("sort", filters.sort);
  if (filters.closed) params.set("status", "done,dismissed");
  return params.toString();
}

export function inboxItemQueryKey(id: string | undefined) {
  return [...INBOX_ITEMS_QUERY_KEY, "detail", id];
}

const INBOX_ITEM_COLLECTIONS = ["count", "list", "waiting-threads"] as const;

export function invalidateInboxItemCollections(queryClient: QueryClient) {
  return Promise.all(
    INBOX_ITEM_COLLECTIONS.map((collection) =>
      queryClient.invalidateQueries({
        queryKey: [...INBOX_ITEMS_QUERY_KEY, collection],
      }),
    ),
  );
}

export function inboxItemListQueryKey(filters: InboxItemListFilters) {
  return [...INBOX_ITEMS_QUERY_KEY, "list", inboxItemListSearch(filters)];
}

export function invalidateInboxItemListsOfThread(
  queryClient: QueryClient,
  threadId: string,
) {
  const lists = [...INBOX_ITEMS_QUERY_KEY, "list"];
  const searches = new Set(
    queryClient
      .getQueriesData<InboxItemListCache>({ queryKey: lists })
      .filter(([, list]) =>
        list?.pages?.some((page) =>
          page.items.some((item) => itemThreadId(item) === threadId),
        ),
      )
      .map(([queryKey]) => queryKey.at(-1)),
  );
  return queryClient.invalidateQueries({
    predicate: (query) => searches.has(query.queryKey.at(-1)),
    queryKey: lists,
  });
}

export function useInboxItemsData(filters: InboxItemListFilters) {
  const search = inboxItemListSearch(filters);
  const query = useInfiniteQuery({
    enabled: filters.enabled ?? true,
    initialPageParam: undefined as string | undefined,
    queryKey: inboxItemListQueryKey(filters),
    queryFn: revalidatedPageQuery(inboxItemListSchema, (pageParam) => {
      const pageParams = new URLSearchParams(search);
      if (pageParam) pageParams.set("cursor", pageParam);
      return `/api/inbox-items?${pageParams.toString()}`;
    }),
    getNextPageParam: (lastPage: InboxItemList) => lastPage.nextCursor,
    placeholderData: keepPreviousData,
    retry: false,
  });
  const pages = query.data?.pages;
  const items = useMemo(
    () => (pages ?? []).flatMap((page) => page.items),
    [pages],
  );
  return { items, moreArchived: Boolean(pages?.[0]?.moreArchived), query };
}

export function useInboxItemData(
  id: string | undefined,
  placeholder?: InboxItemPayload,
) {
  return useQuery({
    ...inboxItemQuery(id),
    enabled: Boolean(id),
    placeholderData: placeholder,
  });
}

function inboxItemQuery(id: string | undefined) {
  return {
    queryKey: inboxItemQueryKey(id),
    queryFn: revalidatedJsonQuery(
      inboxItemSchema,
      `/api/inbox-items/${encodeURIComponent(id!)}`,
    ),
    retry: false,
  };
}

type InboxItemState = InboxItemPayload | "closed" | "pending";

function inboxItemStates(
  reads: {
    data?: InboxItemPayload;
    error: Error | null;
    isFetching: boolean;
  }[],
): InboxItemState[] {
  return reads.map((read) => {
    if (read.isFetching) return "pending";
    if (read.data) return read.data.status === "open" ? read.data : "closed";
    return read.error instanceof DashboardApiError && read.error.status === 404
      ? "closed"
      : "pending";
  });
}

export function useInboxItemStates(ids: readonly string[]): InboxItemState[] {
  return useQueries({
    queries: ids.map((id) => ({
      ...inboxItemQuery(id),
      refetchOnMount: "always" as const,
    })),
    combine: inboxItemStates,
  });
}

export function useLinkedThreadTitles(
  threadIds: readonly string[],
): (string | undefined)[] {
  const urls = typeof window === "undefined" ? [] : threadIds.map(threadUrl);
  const listed = useListedObjects(urls);
  return threadIds.map(
    (_threadId, index) =>
      sameTypeCard(listed(urls[index]).card, "conversation")?.title,
  );
}

export const INBOX_ITEM_ACTION_KEY = [...INBOX_ITEMS_QUERY_KEY, "action"];

const inboxItemActionVariablesSchema = z.object({
  body: inboxItemActionSchema,
  id: z.string(),
  question: z.object({ threadId: z.string(), id: z.string() }).optional(),
  turnConversationIds: z.array(z.string()).optional(),
});

type InboxItemAction = z.output<typeof inboxItemActionVariablesSchema>;

export function inboxItemActionArgs(
  item: Pick<
    InboxItemPayload,
    "addedByTurnId" | "threadIds" | "id" | "owner" | "rootThreadId" | "subject"
  >,
  body: InboxItemActionBody,
): InboxItemAction {
  const threadId = itemThreadId(item);
  return {
    body,
    id: item.id,
    ...(item.subject.kind === "question" && threadId
      ? { question: { threadId, id: item.subject.id } }
      : undefined),
    ...(body.action === "submit" && item.addedByTurnId
      ? { turnConversationIds: item.threadIds }
      : undefined),
  };
}

const inboxItemActionResultSchema = z.object({
  acceptedAtMs: z.number(),
  item: inboxItemSchema,
});

export type InboxItemActionState = InboxItemAction & {
  error: Error | null;
  result?: z.output<typeof inboxItemActionResultSchema>;
  status: "idle" | "pending" | "success" | "error";
  submittedAt: number;
};

export function inboxItemActionState(
  mutation: Mutation<unknown, Error, unknown, unknown>,
): InboxItemActionState | undefined {
  const action = inboxItemActionVariablesSchema.safeParse(
    mutation.state.variables,
  ).data;
  if (!action) return undefined;
  const { data, error, status, submittedAt } = mutation.state;
  const result = inboxItemActionResultSchema.safeParse(data).data;
  return {
    ...action,
    error,
    status,
    submittedAt,
    ...(result ? { result } : undefined),
  };
}

export function closesItem(body: InboxItemActionBody): boolean {
  return body.action !== "take";
}

type InboxItemListCache = InfiniteData<
  ContentVersioned<InboxItemList>,
  string | undefined
>;

type ItemPlaces = {
  item: InboxItemPayload;
  places: { index: number; page: number; queryKey: QueryKey }[];
};

function listsOpenItems(queryKey: QueryKey): boolean {
  const search = new URLSearchParams(String(queryKey.at(-1) ?? ""));
  return !search.has("status") && !search.has("q");
}

function changeCounts(
  queryClient: QueryClient,
  item: InboxItemPayload,
  by: number,
) {
  if (!itemNeedsViewer(item)) return;
  queryClient.setQueriesData<ContentVersioned<InboxItemCount>>(
    { queryKey: [...INBOX_ITEMS_QUERY_KEY, "count"] },
    (count) =>
      count &&
      withoutVersion(
        {
          ...count,
          codeChanges: Math.max(
            0,
            count.codeChanges + (isCodeChangeItem(item) ? by : 0),
          ),
          decisions: Math.max(
            0,
            count.decisions + (inboxItemQuestion(item.request) ? by : 0),
          ),
          needsViewer: Math.max(0, count.needsViewer + by),
          todos: Math.max(
            0,
            count.todos + (item.todoId === undefined ? 0 : by),
          ),
        },
        "contentVersion",
      ),
  );
}

async function takeOutClosedItem(
  queryClient: QueryClient,
  id: string,
): Promise<ItemPlaces | undefined> {
  const lists = { queryKey: [...INBOX_ITEMS_QUERY_KEY, "list"] };
  const counts = { queryKey: [...INBOX_ITEMS_QUERY_KEY, "count"] };
  await Promise.all([
    queryClient.cancelQueries(lists),
    queryClient.cancelQueries(counts),
  ]);
  const taken = takeItemOutOfOpenLists(queryClient, id);
  if (taken) changeCounts(queryClient, taken.item, -1);
  return taken;
}

function takeItemOutOfOpenLists(
  queryClient: QueryClient,
  id: string,
): ItemPlaces | undefined {
  const lists = { queryKey: [...INBOX_ITEMS_QUERY_KEY, "list"] };
  let item: InboxItemPayload | undefined;
  const places: ItemPlaces["places"] = [];
  for (const [queryKey, list] of queryClient.getQueriesData<InboxItemListCache>(
    lists,
  )) {
    if (!list || !listsOpenItems(queryKey)) continue;
    const found = places.length;
    for (const [page, { items }] of list.pages.entries()) {
      const index = items.findIndex((open) => open.id === id);
      if (index < 0) continue;
      item = items[index];
      places.push({ index, page, queryKey });
    }
    if (places.length === found) continue;
    queryClient.setQueryData<InboxItemListCache>(queryKey, {
      ...list,
      pages: list.pages.map((page) =>
        page.items.some((open) => open.id === id)
          ? withoutVersion(
              {
                ...page,
                items: page.items.filter((open) => open.id !== id),
              },
              "contentVersion",
            )
          : page,
      ),
    });
  }
  return item ? { item, places } : undefined;
}

export function useItemFollowsSubjectState(
  id: string | undefined,
  state: string | undefined,
) {
  const queryClient = useQueryClient();
  const seen = useRef({ id, state });
  useEffect(() => {
    const previous = seen.current;
    seen.current = { id, state };
    if (
      !id ||
      previous.id !== id ||
      previous.state === undefined ||
      state === undefined ||
      previous.state === state
    ) {
      return;
    }
    void queryClient
      .fetchQuery({ ...inboxItemQuery(id), staleTime: 0 })
      .then((item) => {
        if (item.status !== "open" && takeItemOutOfOpenLists(queryClient, id))
          void queryClient.invalidateQueries({
            queryKey: [...INBOX_ITEMS_QUERY_KEY, "count"],
          });
      })
      .catch(() => undefined);
  }, [id, state, queryClient]);
}

function putBackItem(queryClient: QueryClient, { item, places }: ItemPlaces) {
  let restored = false;
  for (const place of places) {
    queryClient.setQueryData<InboxItemListCache>(place.queryKey, (list) => {
      if (
        !list ||
        list.pages.some((page) =>
          page.items.some((open) => open.id === item.id),
        )
      )
        return list;
      restored = true;
      return {
        ...list,
        pages: list.pages.map((page, index) =>
          index === place.page
            ? withoutVersion(
                {
                  ...page,
                  items: [
                    ...page.items.slice(0, place.index),
                    item,
                    ...page.items.slice(place.index),
                  ],
                },
                "contentVersion",
              )
            : page,
        ),
      };
    });
  }
  if (restored) changeCounts(queryClient, item, 1);
}

export function inboxItemActionsInFlight(queryClient: QueryClient): number {
  return queryClient.isMutating({ mutationKey: INBOX_ITEM_ACTION_KEY });
}

export function useInboxItemAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: INBOX_ITEM_ACTION_KEY,
    mutationFn: async (args: InboxItemAction) => {
      const item = await post(
        inboxItemSchema,
        `/api/inbox-items/${encodeURIComponent(args.id)}/actions`,
        args.body,
      );
      return { acceptedAtMs: Date.now(), item };
    },
    onMutate: (args) =>
      closesItem(args.body)
        ? takeOutClosedItem(queryClient, args.id)
        : undefined,
    onError: (_error, args, closed) => {
      if (closed) putBackItem(queryClient, closed);
      void queryClient.invalidateQueries({
        exact: true,
        queryKey: inboxItemQueryKey(args.id),
      });
    },
    onSuccess: ({ item }) => {
      if (item.status !== "open") clearAnswerDraft(item.id);
      queryClient.setQueryData(inboxItemQueryKey(item.id), item);
      for (const threadId of item.threadIds) {
        void queryClient.invalidateQueries({
          exact: true,
          queryKey: threadDetailQueryKey(threadId),
        });
      }
      const threadId = itemThreadId(item);
      if (!threadId) return;
      if (item.todoId !== undefined) {
        void queryClient.invalidateQueries({
          queryKey: threadSideReadQueryKey(threadId, "todos"),
        });
      }
      if (item.subject.kind === "question") {
        void queryClient.invalidateQueries({
          queryKey: threadSideReadQueryKey(threadId, "questions"),
        });
      }
    },
    onSettled: () => {
      if (inboxItemActionsInFlight(queryClient) === 1)
        void invalidateInboxItemCollections(queryClient);
    },
  });
}

export type WaitingThread = {
  items: Array<{ plugin?: string; title: string }>;
  waitingSince: string;
};

const NO_WAITING: ReadonlyMap<string, WaitingThread> = new Map();

const waitingThreadsQuery = {
  queryKey: [...INBOX_ITEMS_QUERY_KEY, "waiting-threads"],
  queryFn: revalidatedJsonQuery(
    inboxItemWaitingThreadsSchema,
    "/api/inbox-items/waiting-threads",
  ),
  retry: false,
};

export function useWaitingThreads(): ReadonlyMap<string, WaitingThread> {
  const query = useQuery(waitingThreadsQuery);
  const conversations = query.data?.threads;
  return useMemo(
    () =>
      conversations
        ? new Map(
            conversations.map(({ threadId, items, waitingSince }) => [
              threadId,
              { items, waitingSince },
            ]),
          )
        : NO_WAITING,
    [conversations],
  );
}
