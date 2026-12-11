import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ThreadDetailReport } from "@sentry/junior/api/schema";
import { updateThreadResponseSchema } from "@sentry/junior/api/schema";

import { patch } from "../http";
import { withoutVersion } from "../revalidation";
import { patchFeedThread } from "./threadArchive";
import { mapThreadFeedCache, type ThreadFeedCache } from "./threadFeedCache";
import { threadDetailQueryKey } from "./queries";

type DetailCache = ThreadDetailReport & { detailEtag?: string };

/**
 * Rename one conversation for every viewer. The feed and detail caches show
 * the new title at once. A failed request puts the old caches back.
 */
export function useRenameThread(
  conversationId: string,
  options?: { onError?(): void },
) {
  const queryClient = useQueryClient();
  const feeds = { queryKey: ["dashboard", "conversations"] };
  const detailQueryKey = threadDetailQueryKey(conversationId);
  const setTitle = (displayTitle: string) => {
    queryClient.setQueriesData<ThreadFeedCache>(feeds, (feed) =>
      feed
        ? mapThreadFeedCache(feed, (conversations) =>
            patchFeedThread(conversations, conversationId, {
              displayTitle,
            }),
          )
        : feed,
    );
    queryClient.setQueryData<DetailCache>(detailQueryKey, (detail) =>
      detail
        ? withoutVersion({ ...detail, displayTitle }, "detailEtag")
        : detail,
    );
  };
  return useMutation({
    mutationFn: (title: string) =>
      patch(
        updateThreadResponseSchema,
        `/api/conversations/${encodeURIComponent(conversationId)}`,
        { title },
      ),
    onMutate: async (title) => {
      await Promise.all([
        queryClient.cancelQueries(feeds),
        queryClient.cancelQueries({ queryKey: detailQueryKey }),
      ]);
      const previous = {
        detail: queryClient.getQueryData<DetailCache>(detailQueryKey),
        feeds: queryClient.getQueriesData<ThreadFeedCache>(feeds),
      };
      setTitle(title);
      return previous;
    },
    onError: (_error, _title, previous) => {
      for (const [queryKey, feed] of previous?.feeds ?? []) {
        queryClient.setQueryData(queryKey, feed);
      }
      queryClient.setQueryData(detailQueryKey, previous?.detail);
      options?.onError?.();
    },
    // The answer's title is in every feed, so no feed refetches. The
    // versions poll refreshes the feeds if another change moved them.
    onSuccess: (result, title) => setTitle(result.title ?? title),
    onSettled: () =>
      queryClient.invalidateQueries({
        exact: true,
        queryKey: detailQueryKey,
      }),
  });
}
