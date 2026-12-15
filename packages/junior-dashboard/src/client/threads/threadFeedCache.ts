import type { InfiniteData, QueryClient } from "@tanstack/react-query";
import type { ThreadFeed, ThreadFeedItem } from "@sentry/junior/api/schema";
import { withoutVersion } from "../revalidation";

export type ThreadFeedPage = ThreadFeed & { pageVersion?: string };

export type ThreadFeedCache =
  | ThreadFeed
  | InfiniteData<ThreadFeedPage, string | undefined>;

function isPagedFeed(
  cache: ThreadFeedCache,
): cache is InfiniteData<ThreadFeedPage, string | undefined> {
  return "pages" in cache;
}

export function joinThreadFeedPages(
  data: InfiniteData<ThreadFeed, string | undefined>,
): ThreadFeed {
  const seen = new Set<string>();
  const conversations = data.pages.flatMap((page) =>
    page.threads.filter((conversation) => {
      if (seen.has(conversation.threadId)) return false;
      seen.add(conversation.threadId);
      return true;
    }),
  );
  const first = data.pages[0]!;
  return {
    threads: conversations,
    generatedAt: first.generatedAt,
    source: first.source,
  };
}

export function threadFeedCacheRows(cache: ThreadFeedCache): ThreadFeedItem[] {
  return isPagedFeed(cache)
    ? cache.pages.flatMap((page) => page.threads)
    : cache.threads;
}

export function mapThreadFeedCache(
  cache: ThreadFeedCache,
  map: (conversations: ThreadFeedItem[], first: boolean) => ThreadFeedItem[],
): ThreadFeedCache {
  if (!isPagedFeed(cache)) {
    return { ...cache, threads: map(cache.threads, true) };
  }
  return {
    ...cache,
    pages: cache.pages.map((page, index) =>
      withoutVersion(
        { ...page, threads: map(page.threads, index === 0) },
        "pageVersion",
      ),
    ),
  };
}

export function invalidateThreadFeeds(queryClient: QueryClient) {
  // oxlint-disable-next-line query-invalidation/no-broad-query-invalidation -- Any feed can list the changed row.
  return queryClient.invalidateQueries({
    queryKey: ["dashboard", "conversations"],
  });
}
