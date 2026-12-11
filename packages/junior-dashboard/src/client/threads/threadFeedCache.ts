import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { ThreadFeed, ThreadFeedItem } from "@sentry/junior/api/schema";
import { withoutVersion } from "../revalidation";

/** One loaded page of the viewer's feed, with the version of its body. */
export type ThreadFeedPage = ThreadFeed & { pageVersion?: string };

/**
 * One cached conversation feed. The viewer's feed keeps its loaded pages; a
 * code repository feed keeps one response.
 */
export type ThreadFeedCache =
  | ThreadFeed
  | InfiniteData<ThreadFeedPage, string | undefined>;

function isPagedFeed(
  cache: ThreadFeedCache,
): cache is InfiniteData<ThreadFeedPage, string | undefined> {
  return "pages" in cache;
}

/**
 * Join loaded pages into one feed. New activity moves a row to an earlier
 * page, so a row can be in two pages; the earlier page is newer and wins.
 */
export function joinThreadFeedPages(
  data: InfiniteData<ThreadFeed, string | undefined>,
): ThreadFeed {
  const seen = new Set<string>();
  const conversations = data.pages.flatMap((page) =>
    page.conversations.filter((conversation) => {
      if (seen.has(conversation.conversationId)) return false;
      seen.add(conversation.conversationId);
      return true;
    }),
  );
  const first = data.pages[0]!;
  return {
    conversations,
    generatedAt: first.generatedAt,
    source: first.source,
  };
}

/** Read every cached row of one feed, in feed order. */
export function threadFeedCacheRows(cache: ThreadFeedCache): ThreadFeedItem[] {
  return isPagedFeed(cache)
    ? cache.pages.flatMap((page) => page.conversations)
    : cache.conversations;
}

/**
 * Change the cached rows of one feed. `map` runs once for each page, and
 * `first` is true only for the first page, where new rows go.
 */
export function mapThreadFeedCache(
  cache: ThreadFeedCache,
  map: (conversations: ThreadFeedItem[], first: boolean) => ThreadFeedItem[],
): ThreadFeedCache {
  if (!isPagedFeed(cache)) {
    return { ...cache, conversations: map(cache.conversations, true) };
  }
  return {
    ...cache,
    pages: cache.pages.map((page, index) =>
      withoutVersion(
        { ...page, conversations: map(page.conversations, index === 0) },
        "pageVersion",
      ),
    ),
  };
}

/**
 * Refresh every cached Conversation feed after a change that can add, move,
 * or remove a feed row. The client cannot tell which feeds list the row, so
 * the change refreshes the feed family. Only mounted feeds refetch. Prefer an
 * optimistic `setQueriesData` patch and the versions poll when the change is
 * known in full.
 */
export function invalidateThreadFeeds(queryClient: QueryClient) {
  // oxlint-disable-next-line query-invalidation/no-broad-query-invalidation -- Any feed can list the changed row.
  return queryClient.invalidateQueries({
    queryKey: ["dashboard", "conversations"],
  });
}
