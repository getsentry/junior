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

export function useJoinOrLeaveThread(
  threadId: string,
  options?: { onError?(): void },
) {
  const queryClient = useQueryClient();
  const detailQueryKey = threadDetailQueryKey(threadId);
  return useMutation({
    onError: () => options?.onError?.(),
    mutationFn: async (joined: boolean) => {
      const path = `/api/threads/${encodeURIComponent(threadId)}/participants/me`;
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
    onSettled: () =>
      Promise.all([
        queryClient.invalidateQueries({ queryKey: detailQueryKey }),
        invalidateThreadFeeds(queryClient),
        invalidateMemberSpaces(queryClient),
      ]),
  });
}
