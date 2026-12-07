import { useMutation, useQueryClient } from "@tanstack/react-query";
import { archiveConversationsResponseSchema } from "@sentry/junior/api/schema";

import { post } from "../http";
import { invalidateConversationFeeds } from "./conversationFeedCache";

/** Archive all of the viewer's done conversations once. */
export function useArchiveDoneConversations() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      post(archiveConversationsResponseSchema, "/api/conversations/archive", {
        filter: "done",
      }),
    onSuccess: async () => {
      await invalidateConversationFeeds(queryClient);
    },
  });
}
