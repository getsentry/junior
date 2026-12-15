import { useMutation, useQueryClient } from "@tanstack/react-query";
import { threadLeaveResponseSchema } from "@sentry/junior/api/schema";

import { del } from "../http";
import { invalidateMemberSpaces } from "../spaces/queries";
import { invalidateThreadFeeds } from "./threadFeedCache";
import { threadDetailQueryKey } from "./queries";

export function useLeaveThread(
  threadId: string,
  options?: { onSuccess?(): void },
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: () =>
      del(
        threadLeaveResponseSchema,
        `/api/threads/${encodeURIComponent(threadId)}/participants/me`,
      ),
    onSuccess: () => {
      options?.onSuccess?.();
      queryClient.removeQueries({
        queryKey: threadDetailQueryKey(threadId),
      });
    },
    onSettled: () =>
      Promise.all([
        invalidateThreadFeeds(queryClient),
        invalidateMemberSpaces(queryClient),
      ]),
  });
}
