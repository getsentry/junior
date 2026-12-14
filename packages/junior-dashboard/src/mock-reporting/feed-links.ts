import type { ThreadDetailReport } from "@sentry/junior/api/schema";

const THREAD_FEED_LINK_LIMIT = 3;

const URL_PATTERN = /https?:\/\/[^\s<>|"'`]+/g;
const TRAILING_PUNCTUATION = new Set(".,;:!?)]}*_~");

function cleanUrl(match: string): string | undefined {
  let end = match.length;
  while (end > 0 && TRAILING_PUNCTUATION.has(match[end - 1]!)) end -= 1;
  const trimmed = match.slice(0, end);
  return URL.canParse(trimmed) ? new URL(trimmed).href : undefined;
}

export function mockFeedLinks(
  conversation: ThreadDetailReport,
): string[] | undefined {
  const shown = new Set(
    (conversation.annotations ?? []).flatMap(({ url }) => {
      const href = url ? cleanUrl(url) : undefined;
      return href ? [href] : [];
    }),
  );
  const self = `/conversations/${encodeURIComponent(conversation.threadId)}`;
  const links: string[] = [];
  for (const { data } of [...conversation.events].reverse()) {
    if (data.type !== "message") continue;
    for (const [match] of (data.text ?? "").matchAll(URL_PATTERN)) {
      const href = cleanUrl(match);
      if (
        !href ||
        links.includes(href) ||
        shown.has(href) ||
        new URL(href).pathname === self
      ) {
        continue;
      }
      links.push(href);
      if (links.length === THREAD_FEED_LINK_LIMIT) return links;
    }
  }
  return links.length > 0 ? links : undefined;
}
