import { useCallback, useEffect, useMemo, useRef } from "react";
import {
  keepPreviousData,
  useInfiniteQuery,
  useMutation,
  useMutationState,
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
  conversationDetailReportSchema,
  type ConversationQuestion,
  type ConversationQuestionsReport,
  inboxItemActionSchema,
  inboxItemCountSchema,
  inboxItemListSchema,
  inboxItemSchema,
  inboxItemWaitingConversationsSchema,
  type InboxItemActionBody,
  type InboxItemPayload,
} from "@sentry/junior/api/schema";
import * as z from "zod";

import {
  conversationDetailQueryKey,
  type ConversationSnapshot,
} from "../conversations/queries";
import { clearAnswerDraft } from "../components/answerDrafts";
import { conversationSideReadQueryKey } from "../conversations/conversationSideReads";
import { conversationDetailTitle } from "../format";
import { DashboardApiError, fetchDashboardJson, post } from "../http";
import {
  revalidatedJsonQuery,
  revalidatedPageQuery,
  withoutVersion,
  type ContentVersioned,
} from "../revalidation";
import { itemConversationId, itemNeedsViewer } from "./inboxItemFormat";
import { isCodeChangeItem } from "./inboxModel";

type InboxItemCount = z.output<typeof inboxItemCountSchema>;
type InboxItemList = z.output<typeof inboxItemListSchema>;

/** Prefix of every Inbox item read, for refreshes after a change. */
export const INBOX_ITEMS_QUERY_KEY = ["dashboard", "inbox-items"] as const;

type InboxItemListFilters = {
  /** Only Automation alerts. */
  automationAlerts?: boolean;
  /** Lists the done and dismissed items instead, newest closed first. */
  closed?: boolean;
  conversationId?: string;
  enabled?: boolean;
  forViewer?: boolean;
  q?: string;
  /** Only the items in Inbox rows that the viewer snoozed: Snoozed. */
  snoozed?: boolean;
  /**
   * `waiting` pages the open items that wait on the viewer first, so the
   * first page holds what needs them now.
   */
  sort?: "waiting";
};

function inboxItemListSearch(filters: InboxItemListFilters) {
  const params = new URLSearchParams();
  if (filters.conversationId) {
    params.set("conversationId", filters.conversationId);
  }
  if (filters.forViewer) params.set("for", "viewer");
  if (filters.automationAlerts) params.set("owner", "automation");
  if (filters.q) params.set("q", filters.q);
  if (filters.snoozed) params.set("snoozed", "true");
  if (filters.sort) params.set("sort", filters.sort);
  if (filters.closed) params.set("status", "done,dismissed");
  return params.toString();
}

/** Key one Inbox item. Each Inbox item row reads its own item. */
export function inboxItemQueryKey(id: string | undefined) {
  return [...INBOX_ITEMS_QUERY_KEY, "detail", id];
}

const INBOX_ITEM_COLLECTIONS = [
  "count",
  "list",
  "waiting-conversations",
] as const;

/**
 * Refresh the Inbox item reads that a change to known items moves: the
 * count, the lists, and the waiting Conversations. Write each changed item
 * to its own key, so the rows of the other items do not refetch.
 */
export function invalidateInboxItemCollections(queryClient: QueryClient) {
  return Promise.all(
    INBOX_ITEM_COLLECTIONS.map((collection) =>
      queryClient.invalidateQueries({
        queryKey: [...INBOX_ITEMS_QUERY_KEY, collection],
      }),
    ),
  );
}

/** Key the Inbox item list that these filters read. */
export function inboxItemListQueryKey(filters: InboxItemListFilters) {
  return [...INBOX_ITEMS_QUERY_KEY, "list", inboxItemListSearch(filters)];
}

/**
 * Refresh the Inbox item lists that show an item that one Conversation
 * added. The item's subject card reads that Conversation's detail, so a
 * change there, such as a merged pull request, can come with a change to
 * the item. Only mounted lists refetch.
 */
export function invalidateInboxItemListsOfConversation(
  queryClient: QueryClient,
  conversationId: string,
) {
  const lists = [...INBOX_ITEMS_QUERY_KEY, "list"];
  // Each list key ends with the search of its filters.
  const searches = new Set(
    queryClient
      .getQueriesData<InboxItemListCache>({ queryKey: lists })
      .filter(([, list]) =>
        list?.pages?.some((page) =>
          page.items.some(
            (item) => itemConversationId(item) === conversationId,
          ),
        ),
      )
      .map(([queryKey]) => queryKey.at(-1)),
  );
  return queryClient.invalidateQueries({
    predicate: (query) => searches.has(query.queryKey.at(-1)),
    queryKey: lists,
  });
}

/**
 * List the open Inbox items that the viewer can see, one page at a time.
 * A search also finds archived items, with the first page. `items` holds the
 * items of every loaded page, and `query` loads more. `forViewer` drops the
 * items that are assigned only to other people.
 */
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

/**
 * Read one Inbox item, for a link to an item outside the current list.
 * `placeholder` shows until the read finishes.
 */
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

/** What one item's own read says now, or `pending` while it reads. */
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
    // A missing item is gone. Another failure says nothing.
    return read.error instanceof DashboardApiError && read.error.status === 404
      ? "closed"
      : "pending";
  });
}

/**
 * Read each item again by itself when the caller first asks about it,
 * and say whether it is open, closed, or still reading. A list read holds
 * only its loaded pages, so an item that leaves it may still be open.
 */
export function useInboxItemStates(ids: readonly string[]): InboxItemState[] {
  return useQueries({
    queries: ids.map((id) => ({
      ...inboxItemQuery(id),
      refetchOnMount: "always" as const,
    })),
    combine: inboxItemStates,
  });
}

/**
 * Read the titles of the Conversations linked to an item. Each read asks for
 * one event only. A Conversation that the viewer cannot read has no title.
 */
export function useLinkedConversationTitles(
  conversationIds: readonly string[],
): (string | undefined)[] {
  const queryClient = useQueryClient();
  return useQueries({
    queries: conversationIds.map((conversationId) => ({
      queryKey: ["dashboard", "conversation-title", conversationId],
      queryFn: async ({ signal }: { signal: AbortSignal }) => {
        // An open Conversation reads its full detail. Take the title from
        // that read, cached or in flight, and do not read it a second time.
        const detailKey = conversationDetailQueryKey(conversationId);
        const cached =
          queryClient.getQueryData<ConversationSnapshot>(detailKey);
        if (cached) return conversationDetailTitle(cached) ?? null;
        if (queryClient.getQueryState(detailKey)?.fetchStatus === "fetching") {
          return (
            conversationDetailTitle(
              await queryClient.fetchQuery<ConversationSnapshot>({
                queryKey: detailKey,
              }),
            ) ?? null
          );
        }
        return (
          conversationDetailTitle(
            await fetchDashboardJson(
              conversationDetailReportSchema,
              `/api/conversations/${encodeURIComponent(conversationId)}?limit=1`,
              signal,
            ),
          ) ?? null
        );
      },
      retry: false,
      staleTime: 5 * 60_000,
    })),
  }).map((query) => query.data ?? undefined);
}

const INBOX_ITEM_ACTION_KEY = [...INBOX_ITEMS_QUERY_KEY, "action"];

const inboxItemActionVariablesSchema = z.object({
  body: inboxItemActionSchema,
  id: z.string(),
  /** The question that the item asks, so its transcript card closes too. */
  question: z.object({ conversationId: z.string(), id: z.string() }).optional(),
});

/** One action on one Inbox item, as `useInboxItemAction` sends it. */
type InboxItemAction = z.output<typeof inboxItemActionVariablesSchema>;

/** The action that a mutation of `useInboxItemAction` sends. */
function actionOf(mutation: Mutation<unknown, Error, unknown, unknown>) {
  const parsed = inboxItemActionVariablesSchema.safeParse(
    mutation.state.variables,
  );
  return parsed.success ? parsed.data : undefined;
}

function closesItem(body: InboxItemActionBody): boolean {
  return body.action !== "take";
}

type InboxItemListCache = InfiniteData<
  ContentVersioned<InboxItemList>,
  string | undefined
>;

/** Where one item showed in each open list, so it can go back there. */
type ItemPlaces = {
  item: InboxItemPayload;
  places: { index: number; page: number; queryKey: QueryKey }[];
};

// Lists of closed items, and searches, which also show closed items, keep
// an item that closes.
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

/**
 * Take an item that closes out of every open list and the counts at once.
 * Return where it was, to put it back if the action fails.
 */
async function takeOutClosedItem(
  queryClient: QueryClient,
  id: string,
): Promise<ItemPlaces | undefined> {
  const lists = { queryKey: [...INBOX_ITEMS_QUERY_KEY, "list"] };
  const counts = { queryKey: [...INBOX_ITEMS_QUERY_KEY, "count"] };
  // A read in flight would write the item back.
  await Promise.all([
    queryClient.cancelQueries(lists),
    queryClient.cancelQueries(counts),
  ]);
  return takeItemOutOfOpenLists(queryClient, id);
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
  if (!item) return undefined;
  changeCounts(queryClient, item, -1);
  return { item, places };
}

/**
 * Read an item again by itself when the state of its subject's live card
 * changes, such as a pull request that merged, and take it out of the open
 * lists if it closed. The server closes the item in the webhook that
 * changes the card, and this read is faster than the list read that the
 * versions poll starts, so the row does not wait on a stale ask.
 */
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
        if (item.status !== "open") takeItemOutOfOpenLists(queryClient, id);
      })
      // The list read that the moved token starts shows the change too.
      .catch(() => undefined);
  }, [id, state, queryClient]);
}

/**
 * Put a failed action's item back where it was. Only this item changes,
 * so the other actions in flight keep their own changes.
 */
function putBackItem(queryClient: QueryClient, { item, places }: ItemPlaces) {
  // A read that already shows the item again also counted it.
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

type QuestionsCache = ContentVersioned<ConversationQuestionsReport>;

/** A question in each read before an action closed it, and when. */
type QuestionPlaces = {
  closedAt: string;
  previous: ConversationQuestion;
  queryKey: QueryKey;
}[];

/** A question as the action that closes it at `closedAt` shows it. */
function closedQuestion(
  previous: ConversationQuestion,
  action: InboxItemAction,
  closedAt: string,
): ConversationQuestion {
  const answer =
    action.body.action === "submit"
      ? { ...action.body.answer, requestId: action.id }
      : undefined;
  return {
    ...previous,
    closedAt,
    ...(answer ? { answer, answeredAt: closedAt } : undefined),
  };
}

/**
 * Close the question that an action closes in its Conversation's question
 * reads at once, so its transcript card shows the answer. Return the
 * question as it was, to put it back if the action fails.
 */
async function closeAskedQuestion(
  queryClient: QueryClient,
  action: InboxItemAction,
): Promise<QuestionPlaces> {
  const { question } = action;
  if (!question) return [];
  const reads = {
    queryKey: conversationSideReadQueryKey(
      question.conversationId,
      "questions",
    ),
  };
  // A read in flight would open the question again.
  await queryClient.cancelQueries(reads);
  const closedAt = new Date().toISOString();
  const places: QuestionPlaces = [];
  for (const [queryKey, report] of queryClient.getQueriesData<QuestionsCache>(
    reads,
  )) {
    const previous = report?.questions.find(({ id }) => id === question.id);
    if (!report || !previous || previous.closedAt) continue;
    const closed = closedQuestion(previous, action, closedAt);
    places.push({ closedAt, previous, queryKey });
    // Without its token, the next read gets the server's state in full.
    queryClient.setQueryData<QuestionsCache>(
      queryKey,
      withoutVersion(
        {
          ...report,
          questions: report.questions.map((entry) =>
            entry === previous ? closed : entry,
          ),
        },
        "contentVersion",
      ),
    );
  }
  return places;
}

/** Put back a question that a failed action closed, unless a read did. */
function reopenQuestion(queryClient: QueryClient, places: QuestionPlaces) {
  for (const { closedAt, previous, queryKey } of places) {
    queryClient.setQueryData<QuestionsCache>(
      queryKey,
      (report) =>
        report && {
          ...report,
          questions: report.questions.map((entry) =>
            entry.id === previous.id && entry.closedAt === closedAt
              ? previous
              : entry,
          ),
        },
    );
  }
}

/** How many Inbox item actions are in flight. */
export function inboxItemActionsInFlight(queryClient: QueryClient): number {
  return queryClient.isMutating({ mutationKey: INBOX_ITEM_ACTION_KEY });
}

/**
 * Take, submit, or dismiss one Inbox item. A close takes the item out of
 * the lists and counts, and closes its question, before the server answers,
 * and puts them back if it fails. Then the linked Conversations read again
 * at once, since it can start a Turn there. The lists read again after the
 * last action in flight.
 */
export function useInboxItemAction() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationKey: INBOX_ITEM_ACTION_KEY,
    mutationFn: (args: InboxItemAction) =>
      post(
        inboxItemSchema,
        `/api/inbox-items/${encodeURIComponent(args.id)}/actions`,
        args.body,
      ),
    onMutate: async (args) => {
      if (!closesItem(args.body)) return undefined;
      const [item, question] = await Promise.all([
        takeOutClosedItem(queryClient, args.id),
        closeAskedQuestion(queryClient, args),
      ]);
      return { item, question };
    },
    onError: (_error, args, closed) => {
      if (closed?.item) putBackItem(queryClient, closed.item);
      if (closed) reopenQuestion(queryClient, closed.question);
      void queryClient.invalidateQueries({
        exact: true,
        queryKey: inboxItemQueryKey(args.id),
      });
    },
    // The row of an item that this closes reads it by itself, so it starts
    // from the answer. The reads below start at once and nothing waits on
    // them.
    onSuccess: (item) => {
      if (item.status !== "open") clearAnswerDraft(item.id);
      queryClient.setQueryData(inboxItemQueryKey(item.id), item);
      // The action sends each linked Conversation a message, which can
      // start a Turn. An idle detail would wait for the versions poll.
      for (const conversationId of item.conversationIds) {
        void queryClient.invalidateQueries({
          exact: true,
          queryKey: conversationDetailQueryKey(conversationId),
        });
      }
      const conversationId = itemConversationId(item);
      if (!conversationId) return;
      // A To-do item's action can change the To-do, which Details lists.
      if (item.todoId !== undefined) {
        void queryClient.invalidateQueries({
          queryKey: conversationSideReadQueryKey(conversationId, "todos"),
        });
      }
      // A question's transcript card reads the question, which this can close.
      if (item.subject.kind === "question") {
        void queryClient.invalidateQueries({
          queryKey: conversationSideReadQueryKey(conversationId, "questions"),
        });
      }
    },
    // A read while another action is in flight would show its item again.
    // The action stays in flight until the lists read again, so the lists
    // leave its item out until then.
    onSettled: () =>
      inboxItemActionsInFlight(queryClient) === 1
        ? invalidateInboxItemCollections(queryClient)
        : undefined,
  });
}

/** The ids of the items that an action in flight closes. */
export function useClosingInboxItemIds(): ReadonlySet<string> {
  const ids = useMutationState({
    filters: { mutationKey: INBOX_ITEM_ACTION_KEY, status: "pending" },
    select: (mutation) => {
      const action = actionOf(mutation);
      return action && closesItem(action.body) ? action.id : "";
    },
  });
  const key = ids.filter(Boolean).sort().join("\n");
  return useMemo(() => new Set(key ? key.split("\n") : []), [key]);
}

const closingQuestionsSchema = z.array(
  z.object({ action: inboxItemActionVariablesSchema, closedAt: z.string() }),
);

/**
 * Return a `select` for one Conversation's questions read that shows each
 * question that a viewer's action in flight closes as closed. A read that
 * lands during the action still has the question open, and would open its
 * card again.
 */
export function useClosingQuestions(conversationId: string | undefined) {
  const actions = useMutationState({
    filters: { mutationKey: INBOX_ITEM_ACTION_KEY, status: "pending" },
    select: (mutation) => {
      const action = actionOf(mutation);
      return action &&
        closesItem(action.body) &&
        action.question?.conversationId === conversationId
        ? {
            action,
            closedAt: new Date(mutation.state.submittedAt).toISOString(),
          }
        : undefined;
    },
  });
  const key = JSON.stringify(actions.filter(Boolean));
  return useCallback(
    <T extends ConversationQuestionsReport>(report: T): T => {
      const closing = closingQuestionsSchema.parse(JSON.parse(key));
      if (closing.length === 0) return report;
      return {
        ...report,
        questions: report.questions.map((question) => {
          const pending = closing.find(
            ({ action }) => action.question?.id === question.id,
          );
          return pending && !question.closedAt
            ? closedQuestion(question, pending.action, pending.closedAt)
            : question;
        }),
      };
    },
    [key],
  );
}

/**
 * The viewer's last action on an item, when it failed: its error, and its
 * answer when it was one, so the form shows them again. The form leaves
 * while the action runs, so it cannot keep them itself.
 */
export function useFailedInboxItemAction(id: string) {
  const actions = useMutationState({
    filters: { mutationKey: INBOX_ITEM_ACTION_KEY },
    select: (mutation) => {
      const action = actionOf(mutation);
      return action?.id === id
        ? { body: action.body, error: mutation.state.error }
        : undefined;
    },
  });
  // The mutation cache keeps insertion order, so the last one is newest.
  const last = actions.filter(Boolean).at(-1);
  if (!last?.error) return undefined;
  return {
    error: last.error,
    ...(last.body.action === "submit"
      ? { answer: last.body.answer }
      : undefined),
  };
}

/**
 * Open Inbox items, newest first, that one Conversation waits on the viewer
 * for, and when the wait began (the oldest item).
 */
export type WaitingConversation = {
  items: Array<{ plugin?: string; title: string }>;
  waitingSince: string;
};

const NO_WAITING: ReadonlyMap<string, WaitingConversation> = new Map();

const waitingConversationsQuery = {
  queryKey: [...INBOX_ITEMS_QUERY_KEY, "waiting-conversations"],
  queryFn: revalidatedJsonQuery(
    inboxItemWaitingConversationsSchema,
    "/api/inbox-items/waiting-conversations",
  ),
  retry: false,
};

/** Whether the first read of the waiting Conversations has finished. */
export function useWaitingConversationsSettled(): boolean {
  return !useQuery(waitingConversationsQuery).isPending;
}

/**
 * Return the Conversations that wait on the viewer, by Conversation id: each
 * has a linked open action item assigned to the viewer. An agent's action
 * asks a question; a plugin's action asks for a step such as a merge.
 */
export function useWaitingConversations(): ReadonlyMap<
  string,
  WaitingConversation
> {
  const query = useQuery(waitingConversationsQuery);
  const conversations = query.data?.conversations;
  return useMemo(
    () =>
      conversations
        ? new Map(
            conversations.map(({ conversationId, items, waitingSince }) => [
              conversationId,
              { items, waitingSince },
            ]),
          )
        : NO_WAITING,
    [conversations],
  );
}
