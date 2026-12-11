import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ThreadDetailReport } from "@sentry/junior/api/schema";
import {
  threadJoinResponseSchema,
  threadLeaveResponseSchema,
} from "@sentry/junior/api/schema";

import { del, put } from "../http";
import { withoutVersion } from "../revalidation";
import { threadDetailQueryKey } from "./queries";
import { invalidateMemberSpaces } from "../spaces/queries";
import { invalidateThreadFeeds } from "./threadFeedCache";

/**
 * The viewer joins one conversation, or leaves one where Leave keeps access.
 * Leave drops the viewer's pin, and it archives the conversation when the
 * viewer was the last joined Participant. `useLeaveThread` leaves a
 * private conversation, which ends access.
 */
export function useJoinOrLeaveThread(
  conversationId: string,
  options?: { onError?(): void },
) {
  const queryClient = useQueryClient();
  const detailQueryKey = threadDetailQueryKey(conversationId);
  return useMutation({
    onError: () => options?.onError?.(),
    mutationFn: async (joined: boolean) => {
      const path = `/api/conversations/${encodeURIComponent(conversationId)}/participants/me`;
      const result = joined
        ? await put(threadJoinResponseSchema, path, {})
        : await del(threadLeaveResponseSchema, path);
      return { ...result, joined };
    },
    onSuccess: (result) => {
      queryClient.setQueryData<ThreadDetailReport & { detailEtag?: string }>(
        detailQueryKey,
        (detail) =>
          detail
            ? withoutVersion(
                {
                  ...detail,
                  archivedAt: result.archivedAt,
                  // Joining makes the viewer a Participant, so a Join shows
                  // the reply box before the detail reloads.
                  ...(result.joined
                    ? { isParticipant: true }
                    : { pinnedAt: null, pinPosition: undefined }),
                  joined: result.joined,
                },
                "detailEtag",
              )
            : detail,
      );
    },
    // A Join makes the viewer a Participant, which changes what the detail
    // lets them do. A Lead's joined Participants are its Space's members.
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: detailQueryKey }),
        invalidateThreadFeeds(queryClient),
        invalidateMemberSpaces(queryClient),
      ]),
  });
}
