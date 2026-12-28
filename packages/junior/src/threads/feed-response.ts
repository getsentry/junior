import type { ThreadFeed, ThreadFeedItem } from "./schema/feed";
import { metrics } from "@/chat/sentry";
import type { SerializedResponse } from "@/operations/http";

function countThreads(rows: readonly ThreadFeedItem[]): number {
  let count = 0;
  for (const row of rows) {
    if (row.threads) count += row.threads.length + countThreads(row.threads);
  }
  return count;
}

export function serializeThreadFeed(
  feed: ThreadFeed,
  waitingRows: number,
): SerializedResponse {
  const measured = [
    "activityPreview",
    "participants",
    "sidebarAnnotations",
    "threads",
  ] as const satisfies readonly (keyof ThreadFeedItem)[];
  const chars = {
    activityPreview: 0,
    participants: 0,
    sidebarAnnotations: 0,
    threads: 0,
  };
  const rows = feed.threads.map((row) => {
    const {
      activityPreview: _activityPreview,
      participants: _participants,
      sidebarAnnotations: _sidebarAnnotations,
      threads: _threads,
      ...rest
    } = row;
    let json = JSON.stringify(rest).slice(0, -1);
    for (const key of measured) {
      if (row[key] === undefined) continue;
      const value = JSON.stringify(row[key]);
      chars[key] += value.length;
      json += `,"${key}":${value}`;
    }
    return `${json}}`;
  });
  const { threads: _threads, ...meta } = feed;
  const body = `{"threads":[${rows.join(",")}],${JSON.stringify(meta).slice(1)}`;
  const threads = countThreads(feed.threads);
  metrics.distribution("conversation_feed.response.chars", body.length);
  for (const [field, value] of [
    ["activity_preview", chars.activityPreview],
    ["participants", chars.participants],
    ["sidebar_annotations", chars.sidebarAnnotations],
    ["threads", chars.threads],
  ] as const) {
    metrics.distribution("conversation_feed.response.field_chars", value, {
      attributes: { "app.api.response.field": field },
    });
  }
  metrics.distribution("conversation_feed.rows", feed.threads.length);
  metrics.distribution("conversation_feed.threads", threads);
  metrics.distribution("conversation_feed.waiting_rows", waitingRows);
  return {
    attributes: {
      "app.api.response.field_chars.activity_preview": chars.activityPreview,
      "app.api.response.field_chars.participants": chars.participants,
      "app.api.response.field_chars.sidebar_annotations":
        chars.sidebarAnnotations,
      "app.api.response.field_chars.threads": chars.threads,
      "app.conversation_feed.rows": feed.threads.length,
      "app.conversation_feed.threads": threads,
      "app.conversation_feed.waiting_rows": waitingRows,
    },
    body,
  };
}
