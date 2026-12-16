import {
  keepPreviousData,
  useQuery,
  type QueryClient,
} from "@tanstack/react-query";
import {
  automationListSchema,
  inboxItemCountSchema,
  type AutomationEdit,
} from "@sentry/junior/api/schema";
import pLimit from "p-limit";

import { automationKeys } from "../api";
import { fetchDashboardJson } from "../http";
import { revalidatedJsonQuery } from "../revalidation";
import {
  invalidateInboxItemCollections,
  INBOX_ITEMS_QUERY_KEY,
} from "./queries";

const INBOX_ITEM_COUNT_QUERY_KEY = [...INBOX_ITEMS_QUERY_KEY, "count"];
const ATTENTION_PAGE_READS = 8;

export function useInboxCountData(enabled: boolean) {
  return useQuery({
    enabled,
    placeholderData: keepPreviousData,
    queryKey: INBOX_ITEM_COUNT_QUERY_KEY,
    queryFn: revalidatedJsonQuery(
      inboxItemCountSchema,
      "/api/inbox-items/count?include=automations,snoozed",
    ),
    retry: false,
  });
}

function invalidateAutomationListReads(queryClient: QueryClient) {
  return Promise.all([
    queryClient.invalidateQueries({ queryKey: automationKeys.lists() }),
    queryClient.invalidateQueries({ queryKey: automationKeys.runs() }),
    invalidateInboxItemCollections(queryClient),
  ]);
}

export function refreshChangedAutomation(
  queryClient: QueryClient,
  updated: AutomationEdit,
) {
  queryClient.setQueryData(automationKeys.edit(updated.id), updated);
  return Promise.all([
    invalidateAutomationListReads(queryClient),
    queryClient.invalidateQueries({
      queryKey: automationKeys.one(updated.id),
      predicate: (query) => query.queryKey.at(-1) !== "edit",
    }),
  ]);
}

export function refreshDeletedAutomation(queryClient: QueryClient, id: string) {
  queryClient.removeQueries({ queryKey: automationKeys.one(id) });
  return invalidateAutomationListReads(queryClient);
}

export function scrollPages(query: {
  fetchNextPage(): void;
  hasNextPage: boolean;
  isFetchNextPageError: boolean;
  isFetchingNextPage: boolean;
}) {
  return {
    failed: query.isFetchNextPageError,
    hasMore: query.hasNextPage,
    loadingMore: query.isFetchingNextPage,
    loadMore: () => {
      if (
        query.hasNextPage &&
        !query.isFetchingNextPage &&
        !query.isFetchNextPageError
      )
        query.fetchNextPage();
    },
    retry: () => query.fetchNextPage(),
  };
}

export function useAutomationAttentionData(enabled: boolean) {
  return useQuery({
    enabled,
    queryKey: [...automationKeys.lists(), "scope=attention&owner=me"],
    queryFn: async ({ signal }) => {
      const readPage = (page: number) =>
        fetchDashboardJson(
          automationListSchema,
          `/api/automations?scope=attention&owner=me&pageSize=100&page=${page}`,
          signal,
        );
      const first = await readPage(1);
      const pageCount = Math.ceil(first.total / first.pageSize);
      const limit = pLimit(ATTENTION_PAGE_READS);
      const rest = await Promise.all(
        Array.from({ length: Math.max(pageCount - 1, 0) }, (_, index) =>
          limit(() => readPage(index + 2)),
        ),
      );
      return {
        ...first,
        automations: [first, ...rest].flatMap((page) => page.automations),
      };
    },
    retry: false,
  });
}
