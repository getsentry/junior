import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ThreadDetailReport } from "@sentry/junior/api/schema";
import { updateThreadResponseSchema } from "@sentry/junior/api/schema";

import { patch } from "../http";
import { withoutVersion } from "../revalidation";
import { patchFeedThread } from "./threadArchive";
import { mapThreadFeedCache, type ThreadFeedCache } from "./threadFeedCache";
import { threadDetailQueryKey } from "./queries";

/**
 * Detach a conversation from its Slack thread, so updates stay here, or
 * attach it again.
 */
export function useThreadDelivery(
  conversationId: string,
  options?: { onError?(): void },
) {
  const queryClient = useQueryClient();
  const detailQueryKey = threadDetailQueryKey(conversationId);
  return useMutation({
    onError: () => options?.onError?.(),
    mutationFn: (paused: boolean) =>
      patch(
        updateThreadResponseSchema,
        `/api/conversations/${encodeURIComponent(conversationId)}`,
        { deliveryPaused: paused },
      ),
    onSuccess: (result, paused) => {
      const deliveryPaused = result.deliveryPaused ?? paused;
      // A row menu reads the feed row until the detail loads, so both show
      // the new state.
      queryClient.setQueriesData<ThreadFeedCache>(
        { queryKey: ["dashboard", "conversations"] },
        (feed) =>
          feed
            ? mapThreadFeedCache(feed, (conversations) =>
                patchFeedThread(conversations, conversationId, {
                  deliveryPaused,
                }),
              )
            : feed,
      );
      queryClient.setQueryData<ThreadDetailReport & { detailEtag?: string }>(
        detailQueryKey,
        (detail) =>
          detail
            ? withoutVersion({ ...detail, deliveryPaused }, "detailEtag")
            : detail,
      );
    },
  });
}
