import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ThreadDetailReport } from "@sentry/junior/api/schema";
import { pinThreadResponseSchema } from "@sentry/junior/api/schema";

import { patch } from "../http";
import { withoutVersion } from "../revalidation";
import {
  threadFeedCacheRows,
  invalidateThreadFeeds,
  mapThreadFeedCache,
  type ThreadFeedCache,
} from "./threadFeedCache";
import { threadDetailQueryKey } from "./queries";

type DetailCache = ThreadDetailReport & { detailEtag?: string };

const PIN_MUTATION_KEY = ["dashboard", "conversation-pin"];

type ViewerMarks = {
  archivedAt?: string | null;
  pinnedAt?: string | null;
  pinPosition?: number;
};

export function usePinThread(
  threadId: string,
  options?: { onError?(pinned: boolean): void; onSuccess?(): void },
) {
  const queryClient = useQueryClient();
  const feeds = { queryKey: ["dashboard", "conversations"] };
  const detailQueryKey = threadDetailQueryKey(threadId);
  const setMarks = (viewerMarks: ViewerMarks) =>
    queryClient.setQueriesData<ThreadFeedCache>(feeds, (feed) =>
      feed
        ? mapThreadFeedCache(feed, (conversations) =>
            conversations.map((conversation) =>
              conversation.threadId === threadId
                ? { ...conversation, ...viewerMarks }
                : conversation,
            ),
          )
        : feed,
    );
  const setPinnedAt = (pinnedAt: string | null) => {
    const viewerMarks = pinnedAt
      ? { archivedAt: null, pinnedAt, pinPosition: undefined }
      : { pinnedAt, pinPosition: undefined };
    setMarks(viewerMarks);
    queryClient.setQueryData<DetailCache>(detailQueryKey, (detail) =>
      detail
        ? withoutVersion({ ...detail, ...viewerMarks }, "detailEtag")
        : detail,
    );
  };
  return useMutation({
    mutationKey: PIN_MUTATION_KEY,
    mutationFn: (pinned: boolean) =>
      patch(
        pinThreadResponseSchema,
        `/api/threads/${encodeURIComponent(threadId)}/pin`,
        { pinned },
      ),
    onMutate: async (pinned) => {
      await Promise.all([
        queryClient.cancelQueries(feeds),
        queryClient.cancelQueries({ queryKey: detailQueryKey }),
      ]);
      const row = queryClient
        .getQueriesData<ThreadFeedCache>(feeds)
        .flatMap(([, feed]) => (feed ? threadFeedCacheRows(feed) : []))
        .find((conversation) => conversation.threadId === threadId);
      const previous = {
        detail: queryClient.getQueryData<DetailCache>(detailQueryKey),
        marks: row && {
          archivedAt: row.archivedAt,
          pinnedAt: row.pinnedAt,
          pinPosition: row.pinPosition,
        },
      };
      setPinnedAt(pinned ? new Date().toISOString() : null);
      return previous;
    },
    onError: (_error, pinned, previous) => {
      if (previous?.marks) setMarks(previous.marks);
      queryClient.setQueryData(detailQueryKey, previous?.detail);
      options?.onError?.(pinned);
    },
    onSuccess: (result) => {
      setPinnedAt(result.pinnedAt);
      options?.onSuccess?.();
    },
    onSettled: () =>
      Promise.all([
        queryClient.isMutating({ mutationKey: PIN_MUTATION_KEY }) === 1
          ? invalidateThreadFeeds(queryClient)
          : undefined,
        queryClient.invalidateQueries({
          exact: true,
          queryKey: detailQueryKey,
        }),
      ]),
  });
}
