import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ConversationDetailReport } from "@sentry/junior/api/schema";
import { updateConversationResponseSchema } from "@sentry/junior/api/schema";

import { patch } from "../http";
import { withoutVersion } from "../revalidation";
import { patchFeedConversation } from "./conversationArchive";
import {
  mapConversationFeedCache,
  type ConversationFeedCache,
} from "./conversationFeedCache";
import { conversationDetailQueryKey } from "./queries";

/**
 * Detach a conversation from its Slack thread, so updates stay here, or
 * attach it again.
 */
export function useConversationDelivery(
  conversationId: string,
  options?: { onError?(): void },
) {
  const queryClient = useQueryClient();
  const detailQueryKey = conversationDetailQueryKey(conversationId);
  return useMutation({
    onError: () => options?.onError?.(),
    mutationFn: (paused: boolean) =>
      patch(
        updateConversationResponseSchema,
        `/api/conversations/${encodeURIComponent(conversationId)}`,
        { deliveryPaused: paused },
      ),
    onSuccess: (result, paused) => {
      const deliveryPaused = result.deliveryPaused ?? paused;
      // A row menu reads the feed row until the detail loads, so both show
      // the new state.
      queryClient.setQueriesData<ConversationFeedCache>(
        { queryKey: ["dashboard", "conversations"] },
        (feed) =>
          feed
            ? mapConversationFeedCache(feed, (conversations) =>
                patchFeedConversation(conversations, conversationId, {
                  deliveryPaused,
                }),
              )
            : feed,
      );
      queryClient.setQueryData<
        ConversationDetailReport & { detailEtag?: string }
      >(detailQueryKey, (detail) =>
        detail
          ? withoutVersion({ ...detail, deliveryPaused }, "detailEtag")
          : detail,
      );
    },
  });
}
