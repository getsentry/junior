import { useMutation, useQueryClient } from "@tanstack/react-query";
import { archiveThreadsResponseSchema } from "@sentry/junior/api/schema";

import { post } from "../http";
import { invalidateThreadFeeds } from "./threadFeedCache";

/** Archive all of the viewer's done conversations once. */
export function useArchiveDoneThreads() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      post(archiveThreadsResponseSchema, "/api/conversations/archive", {
        filter: "done",
      }),
    onSuccess: async () => {
      await invalidateThreadFeeds(queryClient);
    },
  });
}
