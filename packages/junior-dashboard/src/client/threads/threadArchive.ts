import {
  mutationOptions,
  type QueryClient,
  useMutation,
  useMutationState,
  useQueryClient,
} from "@tanstack/react-query";
import type {
  ThreadDetailReport,
  ThreadFeedItem,
  ThreadSummaryReport,
} from "@sentry/junior/api/schema";
import { archiveThreadsResponseSchema } from "@sentry/junior/api/schema";
import { useEffect } from "react";
import { useLocation, useNavigate } from "react-router";

import { buildThreads } from "../format";
import { post } from "../http";
import { withoutVersion } from "../revalidation";
import { invalidateMemberSpaces } from "../spaces/queries";
import type { Thread } from "../types";
import {
  threadFeedCacheRows,
  mapThreadFeedCache,
  type ThreadFeedCache,
  invalidateThreadFeeds,
} from "./threadFeedCache";
import { threadDetailQueryKey, type ThreadSnapshot } from "./queries";

export function patchFeedThread(
  items: ThreadFeedItem[],
  threadId: string,
  marks: Partial<ThreadFeedItem>,
): ThreadFeedItem[] {
  return items.map((item) =>
    item.threadId === threadId
      ? { ...item, ...marks }
      : item.threads
        ? {
            ...item,
            threads: patchFeedThread(item.threads, threadId, marks),
          }
        : item,
  );
}

function findFeedRow(
  items: ThreadFeedItem[],
  threadId: string,
  parentThreadId?: string,
): { parentThreadId?: string | undefined; row: ThreadFeedItem } | undefined {
  for (const item of items) {
    if (item.threadId === threadId) {
      return { parentThreadId, row: item };
    }
    const nested =
      item.threads && findFeedRow(item.threads, threadId, item.threadId);
    if (nested) return nested;
  }
  return undefined;
}

function withRestoredThread(
  items: ThreadFeedItem[],
  parentThreadId: string,
  thread: ThreadFeedItem,
): ThreadFeedItem[] {
  return items.map((item) =>
    item.threadId === parentThreadId
      ? {
          ...item,
          threads: [...(item.threads ?? []), thread].sort((a, b) =>
            b.lastSeenAt.localeCompare(a.lastSeenAt),
          ),
        }
      : item.threads
        ? {
            ...item,
            threads: withRestoredThread(item.threads, parentThreadId, thread),
          }
        : item,
  );
}

function isTreeArchiveRead({ queryKey }: { queryKey: readonly unknown[] }) {
  return (
    queryKey[0] === "conversation" &&
    (queryKey[2] === "detail" || queryKey[2] === "agents")
  );
}

function archivedThreadQueryKey(threadId: string) {
  return ["dashboard", "archived-conversation", threadId] as const;
}

function threadFeedStatus(
  queryKey: readonly unknown[],
): "active" | "archived" | undefined {
  const status = queryKey[queryKey.length - 1];
  return status === "active" || status === "archived" ? status : undefined;
}

type ArchivedThreadSnapshot = {
  conversation: ThreadFeedItem;
  feedQueryHashes: string[];
  parentThreadId?: string | undefined;
};

const archiveThreadMutationKey = ["dashboard", "archive-conversation"] as const;

type ArchiveThreadVariables = {
  archived: boolean;
  lastSeenAt: string;
};

type ArchiveThreadMutationContext = {
  archivedQueryKey: ReturnType<typeof archivedThreadQueryKey>;
  archivedSnapshot?: ArchivedThreadSnapshot;
  detailQueryKey: ReturnType<typeof threadDetailQueryKey>;
  previousArchivedSnapshot?: ArchivedThreadSnapshot;
  previousDetail?: ThreadDetailReport;
  previousFeeds: Array<[readonly unknown[], ThreadFeedCache | undefined]>;
};

export type PendingArchiveThreadUpdate = {
  archived: boolean;
  conversation?: ThreadSummaryReport | undefined;
  threadId: string;
};

export function usePendingArchiveThreadUpdates() {
  return useMutationState({
    filters: {
      mutationKey: archiveThreadMutationKey,
      status: "pending",
    },
    select: (mutation) => {
      const variables = mutation.state.variables as ArchiveThreadVariables;
      const context = mutation.state.context as
        | ArchiveThreadMutationContext
        | undefined;
      const threadId = mutation.options.mutationKey?.[2];
      return {
        archived: variables.archived,
        conversation: context?.archivedSnapshot?.parentThreadId
          ? undefined
          : context?.archivedSnapshot?.conversation,
        threadId: typeof threadId === "string" ? threadId : "",
      } satisfies PendingArchiveThreadUpdate;
    },
  });
}

export type ArchivedFromThreadState = {
  archivedConversation: Thread;
};

function useLatestArchiveStatus(threadId: string | undefined) {
  const statuses = useMutationState({
    filters: {
      exact: true,
      mutationKey: [...archiveThreadMutationKey, threadId],
    },
    select: (mutation) => mutation.state.status,
  });
  return threadId ? statuses.at(-1) : undefined;
}

export function useThreadPageArchiveResult(
  onArchived: (conversation: Thread) => void,
  onArchiveError: (conversation: Thread, wasArchiving: boolean) => void,
) {
  const location = useLocation();
  const navigate = useNavigate();
  const conversation = (location.state as ArchivedFromThreadState | null)
    ?.archivedConversation;
  const status = useLatestArchiveStatus(conversation?.id);
  useEffect(() => {
    if (!conversation || (status !== "success" && status !== "error")) return;
    if (status === "success") onArchived(conversation);
    else onArchiveError(conversation, true);
    void navigate(
      { hash: location.hash, search: location.search },
      { replace: true, state: null },
    );
  }, [
    conversation,
    location.hash,
    location.search,
    navigate,
    onArchiveError,
    onArchived,
    status,
  ]);
}

type ArchiveThreadOptions = {
  onError?(): void;
  onSuccess?(archivedAt: string | null): void;
};

export function useArchiveThread(
  threadId: string,
  options?: ArchiveThreadOptions,
) {
  const queryClient = useQueryClient();
  return useMutation(
    archiveThreadMutationOptions(queryClient, threadId, options),
  );
}

export function archiveThreadMutationOptions(
  queryClient: QueryClient,
  threadId: string,
  options?: ArchiveThreadOptions,
) {
  return mutationOptions({
    mutationKey: [...archiveThreadMutationKey, threadId],
    mutationFn: async ({ archived, lastSeenAt }: ArchiveThreadVariables) => {
      const { threads: conversations } = await post(
        archiveThreadsResponseSchema,
        "/api/threads/archive",
        {
          applyToChildren: true,
          archived,
          threads: [{ threadId, lastSeenAt }],
        },
      );
      return {
        archivedAt:
          conversations.find((row) => row.threadId === threadId)?.archivedAt ??
          null,
      };
    },
    onMutate: async (args) => {
      const conversationQueries = { queryKey: ["dashboard", "conversations"] };
      const detailQueryKey = threadDetailQueryKey(threadId);
      const archivedQueryKey = archivedThreadQueryKey(threadId);
      await Promise.all([
        queryClient.cancelQueries(conversationQueries),
        queryClient.cancelQueries({ queryKey: detailQueryKey }),
      ]);
      const previousFeeds =
        queryClient.getQueriesData<ThreadFeedCache>(conversationQueries);
      const previousDetail =
        queryClient.getQueryData<ThreadDetailReport>(detailQueryKey);
      const previousArchivedSnapshot =
        queryClient.getQueryData<ArchivedThreadSnapshot>(archivedQueryKey);
      const archivedAt = args.archived ? new Date().toISOString() : null;
      const viewerMarks = { archivedAt };
      const archivedSnapshot =
        buildArchivedThreadSnapshot(previousFeeds, threadId) ??
        previousArchivedSnapshot;

      for (const [queryKey, feed] of previousFeeds) {
        if (!feed) continue;
        const conversationExists = Boolean(
          findFeedRow(threadFeedCacheRows(feed), threadId),
        );
        const feedStatus = threadFeedStatus(queryKey);
        const shouldRestore =
          !args.archived &&
          !conversationExists &&
          Boolean(archivedSnapshot) &&
          feedStatus !== "archived";
        const restoreParentId = archivedSnapshot?.parentThreadId;
        queryClient.setQueryData<ThreadFeedCache>(
          queryKey,
          mapThreadFeedCache(feed, (pageRows, first) => {
            const conversations = !shouldRestore
              ? patchFeedThread(pageRows, threadId, viewerMarks)
              : restoreParentId
                ? withRestoredThread(pageRows, restoreParentId, {
                    ...archivedSnapshot.conversation,
                    archivedAt: null,
                  })
                : first
                  ? [
                      ...pageRows,
                      { ...archivedSnapshot!.conversation, archivedAt: null },
                    ].sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt))
                  : pageRows;
            return args.archived
              ? withoutThreads(
                  conversations,
                  (thread) => thread.threadId === threadId,
                )
              : conversations;
          }),
        );
      }
      queryClient.setQueryData<ThreadSnapshot>(detailQueryKey, (detail) =>
        detail
          ? withoutVersion({ ...detail, ...viewerMarks }, "detailEtag")
          : detail,
      );
      if (archivedSnapshot) {
        queryClient.setQueryData(archivedQueryKey, archivedSnapshot);
      }
      return {
        archivedQueryKey,
        archivedSnapshot,
        detailQueryKey,
        previousArchivedSnapshot,
        previousDetail,
        previousFeeds,
      } satisfies ArchiveThreadMutationContext;
    },
    onError: (_error, _args, context) => {
      for (const [queryKey, feed] of context?.previousFeeds ?? []) {
        queryClient.setQueryData(queryKey, feed);
      }
      if (context) {
        queryClient.setQueryData(
          context.detailQueryKey,
          context.previousDetail,
        );
        if (context.previousArchivedSnapshot) {
          queryClient.setQueryData(
            context.archivedQueryKey,
            context.previousArchivedSnapshot,
          );
        } else {
          queryClient.removeQueries({
            exact: true,
            queryKey: context.archivedQueryKey,
          });
        }
      }
      options?.onError?.();
    },
    onSuccess: (result, args) => {
      queryClient.setQueryData<ThreadSnapshot>(
        threadDetailQueryKey(threadId),
        (detail) =>
          detail
            ? withoutVersion(
                { ...detail, archivedAt: result.archivedAt },
                "detailEtag",
              )
            : detail,
      );
      if (!args.archived) {
        queryClient.removeQueries({
          exact: true,
          queryKey: archivedThreadQueryKey(threadId),
        });
      }
      options?.onSuccess?.(result.archivedAt);
    },
    onSettled: async () => {
      await Promise.all([
        invalidateThreadFeeds(queryClient),
        invalidateMemberSpaces(queryClient),
        // oxlint-disable-next-line query-invalidation/no-broad-query-invalidation -- The client does not know which Location lists it.
        queryClient.invalidateQueries({ queryKey: ["dashboard", "locations"] }),
        // oxlint-disable-next-line query-invalidation/no-broad-query-invalidation -- The client does not know which People list it.
        queryClient.invalidateQueries({ queryKey: ["dashboard", "people"] }),
        queryClient.invalidateQueries({ predicate: isTreeArchiveRead }),
      ]);
    },
  });
}

function buildArchivedThreadSnapshot(
  feeds: Array<[readonly unknown[], ThreadFeedCache | undefined]>,
  threadId: string,
): ArchivedThreadSnapshot | undefined {
  let found: ReturnType<typeof findFeedRow>;
  const feedQueryHashes: string[] = [];
  for (const [queryKey, feed] of feeds) {
    const feedRow = feed
      ? findFeedRow(threadFeedCacheRows(feed), threadId)
      : undefined;
    if (!feedRow) continue;
    found ??= feedRow;
    feedQueryHashes.push(JSON.stringify(queryKey));
  }
  return found
    ? {
        conversation: found.row,
        feedQueryHashes,
        parentThreadId: found.parentThreadId,
      }
    : undefined;
}

export function applyPendingArchiveUpdate(
  conversation: Thread | undefined,
  update: PendingArchiveThreadUpdate | undefined,
): Thread | undefined {
  const updatedConversation =
    conversation ??
    (update?.conversation ? buildThreads([update.conversation])[0] : undefined);
  if (!updatedConversation || !update) return updatedConversation;
  const archivedAt = update.archived
    ? (updatedConversation.archivedAt ?? updatedConversation.lastSeenAt)
    : null;
  return { ...updatedConversation, archivedAt };
}

export function withoutThreads<T extends { threads?: T[] | undefined }>(
  rows: T[],
  isDropped: (thread: T) => boolean,
): T[] {
  return rows.map((row) => {
    if (!row.threads) return row;
    const { threads, ...rest } = row;
    const kept = withoutThreads(
      threads.filter((thread) => !isDropped(thread)),
      isDropped,
    );
    return (kept.length ? { ...rest, threads: kept } : rest) as T;
  });
}
