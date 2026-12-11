import type { ThreadFeed } from "@sentry/junior/api/schema";

const MOCK_FEED_PAGE_SIZE = 50;

/**
 * Read one page of a mock feed like the API: rows go by newest activity,
 * pins come first on the first page and are not paged, and `nextCursor`
 * names the last row of the page.
 * Return undefined for a cursor that names no row.
 */
export function mockThreadFeedPage(
  feed: ThreadFeed,
  options: { cursor?: string; pinsFirst: boolean },
): ThreadFeed | undefined {
  // Fixtures and new sends are not in activity order.
  const byActivity = [...feed.threads].sort((a, b) =>
    b.lastSeenAt.localeCompare(a.lastSeenAt),
  );
  const pinned = options.pinsFirst
    ? byActivity.filter((conversation) => conversation.pinnedAt)
    : [];
  const rows = options.pinsFirst
    ? byActivity.filter((conversation) => !conversation.pinnedAt)
    : byActivity;
  const start = options.cursor
    ? rows.findIndex(
        (conversation) => conversation.threadId === options.cursor,
      ) + 1
    : 0;
  if (options.cursor && start === 0) return undefined;
  const page = rows.slice(start, start + MOCK_FEED_PAGE_SIZE);
  const last = page.at(-1);
  return {
    ...feed,
    threads: options.cursor ? page : [...pinned, ...page],
    ...(last && start + MOCK_FEED_PAGE_SIZE < rows.length
      ? { nextCursor: last.threadId }
      : undefined),
  };
}
