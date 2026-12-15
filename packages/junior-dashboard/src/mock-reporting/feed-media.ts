import type {
  ThreadDetailReport,
  ThreadFeedItem,
} from "@sentry/junior/api/schema";

type ThreadFeedMedia = NonNullable<ThreadFeedItem["media"]>[number];

const THREAD_FEED_MEDIA_LIMIT = 3;

export function mockFeedMedia(
  conversation: ThreadDetailReport,
): ThreadFeedMedia[] | undefined {
  const media: ThreadFeedMedia[] = [];
  const seen = new Set<string>();
  for (const { data } of [...conversation.events].reverse()) {
    if (data.type !== "message" && data.type !== "attachments_delivered") {
      continue;
    }
    for (const { contentType, filename, id } of data.attachments ?? []) {
      const key = `${id}\n${filename}`;
      if (seen.has(key)) continue;
      seen.add(key);
      media.push({ contentType, filename, id });
    }
  }
  return media.length > 0 ? media.slice(0, THREAD_FEED_MEDIA_LIMIT) : undefined;
}
