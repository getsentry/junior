import { useMutation, useQueryClient } from "@tanstack/react-query";
import { threadLeaveResponseSchema } from "@sentry/junior/api/schema";

import { del } from "../http";
import { invalidateMemberSpaces } from "../spaces/queries";
import { invalidateThreadFeeds } from "./threadFeedCache";
import { threadDetailQueryKey } from "./queries";

/**
 * Leave one private conversation. The viewer loses access, so the caller
 * moves off the page. The API acts only on the viewer.
 */
export function useLeaveThread(
  conversationId: string,
  options?: { onSuccess?(): void },
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      del(
        threadLeaveResponseSchema,
        `/api/conversations/${encodeURIComponent(conversationId)}/participants/me`,
      ),
    onSuccess: () => {
      options?.onSuccess?.();
      // Drop the cached detail, so Back cannot show the transcript.
      queryClient.removeQueries({
        queryKey: threadDetailQueryKey(conversationId),
      });
    },
    // A Lead's joined Participants are its Space's members.
    onSettled: () =>
      Promise.all([
        invalidateThreadFeeds(queryClient),
        invalidateMemberSpaces(queryClient),
      ]),
  });
}
