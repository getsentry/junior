import { useInfiniteQuery } from "@tanstack/react-query";
import { INPUT_IMAGE_TYPES } from "@sentry/junior/api/schema";
import type { ThreadDetailReport } from "@sentry/junior/api/schema";
import { readThreadData, readThreadEvents } from "../threads/queries";
import type { Thread } from "../types";

export type ThreadMedia = NonNullable<Thread["media"]>[number];

export const FEED_MEDIA_LIMIT = 3;

export function isImageMedia(media: ThreadMedia): boolean {
  return INPUT_IMAGE_TYPES.some((type) => type === media.contentType);
}

function pageImages(events: ThreadDetailReport["events"]): ThreadMedia[] {
  const media: ThreadMedia[] = [];
  for (const { data } of [...events].reverse()) {
    if (data.type !== "message" && data.type !== "attachments_delivered") {
      continue;
    }
    for (const { contentType, filename, id, pending } of data.attachments ??
      []) {
      if (pending) continue;
      const file = { contentType, filename, id };
      if (isImageMedia(file)) media.push(file);
    }
  }
  return media;
}

export function useThreadImages(threadId: string, enabled: boolean) {
  const query = useInfiniteQuery({
    queryKey: ["dashboard", "conversation-images", threadId],
    queryFn: async ({ pageParam, signal }) => {
      const page = pageParam
        ? await readThreadEvents(threadId, pageParam, signal)
        : await readThreadData(threadId, signal);
      return {
        images: pageImages(page.events),
        previousCursor: page.previousCursor,
      };
    },
    initialPageParam: "",
    getNextPageParam: (page) => page.previousCursor,
    enabled,
    staleTime: 60_000,
  });
  return {
    done: query.isSuccess && !query.hasNextPage,
    images: query.data?.pages.flatMap((page) => page.images) ?? [],
    loadMore() {
      if (query.hasNextPage && !query.isFetchingNextPage) {
        void query.fetchNextPage();
      }
    },
    loading: query.isFetching,
    pages: query.data?.pages.length ?? 0,
  };
}
