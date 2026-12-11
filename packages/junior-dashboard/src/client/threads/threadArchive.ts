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

/** Apply a patch to one feed row, at any depth of nested Threads. */
export function patchFeedThread(
  items: ThreadFeedItem[],
  conversationId: string,
  marks: Partial<ThreadFeedItem>,
): ThreadFeedItem[] {
  return items.map((item) =>
    item.conversationId === conversationId
      ? { ...item, ...marks }
      : item.threads
        ? {
            ...item,
            threads: patchFeedThread(item.threads, conversationId, marks),
          }
        : item,
  );
}

/** Find a feed row at any depth, with the row whose `threads` hold it. */
function findFeedRow(
  items: ThreadFeedItem[],
  conversationId: string,
  parentConversationId?: string,
):
  | { parentConversationId?: string | undefined; row: ThreadFeedItem }
  | undefined {
  for (const item of items) {
    if (item.conversationId === conversationId) {
      return { parentConversationId, row: item };
    }
    const nested =
      item.threads &&
      findFeedRow(item.threads, conversationId, item.conversationId);
    if (nested) return nested;
  }
  return undefined;
}

/** Put a restored Thread back under the feed row that held it. */
function withRestoredThread(
  items: ThreadFeedItem[],
  parentConversationId: string,
  thread: ThreadFeedItem,
): ThreadFeedItem[] {
  return items.map((item) =>
    item.conversationId === parentConversationId
      ? {
          ...item,
          threads: [...(item.threads ?? []), thread].sort((a, b) =>
            b.lastSeenAt.localeCompare(a.lastSeenAt),
          ),
        }
      : item.threads
        ? {
            ...item,
            threads: withRestoredThread(
              item.threads,
              parentConversationId,
              thread,
            ),
          }
        : item,
  );
}

/**
 * An archive can also write descendants, which show in other detail pages
 * and in their ancestors' child-agents reports.
 */
function isTreeArchiveRead({ queryKey }: { queryKey: readonly unknown[] }) {
  return (
    queryKey[0] === "conversation" &&
    (queryKey[2] === "detail" || queryKey[2] === "agents")
  );
}

function archivedThreadQueryKey(conversationId: string) {
  return ["dashboard", "archived-conversation", conversationId] as const;
}

/** Read active/archived status from a dashboard conversations query key. */
function threadFeedStatus(
  queryKey: readonly unknown[],
): "active" | "archived" | undefined {
  const status = queryKey[queryKey.length - 1];
  return status === "active" || status === "archived" ? status : undefined;
}

type ArchivedThreadSnapshot = {
  conversation: ThreadFeedItem;
  feedQueryHashes: string[];
  /** Set for a nested Thread: the feed row whose `threads` held it. */
  parentConversationId?: string | undefined;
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
  conversationId: string;
};

/** Read pending archive state so refetches cannot visually replace optimistic UI. */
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
      const conversationId = mutation.options.mutationKey?.[2];
      return {
        archived: variables.archived,
        // A nested Thread is restored under its parent by the cache write, not
        // as a top-level row.
        conversation: context?.archivedSnapshot?.parentConversationId
          ? undefined
          : context?.archivedSnapshot?.conversation,
        conversationId:
          typeof conversationId === "string" ? conversationId : "",
      } satisfies PendingArchiveThreadUpdate;
    },
  });
}

/**
 * Router state for home after a conversation archives itself. Home reports
 * the background archive result, because the conversation page is gone.
 */
export type ArchivedFromThreadState = {
  archivedConversation: Thread;
};

/** Read the newest archive or restore status for one conversation. */
function useLatestArchiveStatus(conversationId: string | undefined) {
  const statuses = useMutationState({
    filters: {
      exact: true,
      mutationKey: [...archiveThreadMutationKey, conversationId],
    },
    select: (mutation) => mutation.state.status,
  });
  // The mutation cache keeps insertion order, so the last entry is newest.
  return conversationId ? statuses.at(-1) : undefined;
}

/**
 * Report an archive started on the conversation page, which navigated home
 * before the request finished.
 */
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
    // Clear the state so a reload or a later restore does not report again.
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

/** Archive or restore one conversation with an immediate reversible cache update. */
export function useArchiveThread(
  conversationId: string,
  options?: ArchiveThreadOptions,
) {
  const queryClient = useQueryClient();
  return useMutation(
    archiveThreadMutationOptions(queryClient, conversationId, options),
  );
}

/**
 * Build the archive mutation for callers that outlive a component, such as a
 * toast action. The shared mutation key keeps pending-state readers in sync.
 */
export function archiveThreadMutationOptions(
  queryClient: QueryClient,
  conversationId: string,
  options?: ArchiveThreadOptions,
) {
  return mutationOptions({
    mutationKey: [...archiveThreadMutationKey, conversationId],
    // The dashboard archives a Conversation with its children, and restores
    // the children archived with it. A child page confirms first. A root
    // archive hid its tree before, so it needs no confirm.
    mutationFn: async ({ archived, lastSeenAt }: ArchiveThreadVariables) => {
      const { conversations } = await post(
        archiveThreadsResponseSchema,
        "/api/conversations/archive",
        {
          applyToChildren: true,
          archived,
          conversations: [{ conversationId, lastSeenAt }],
        },
      );
      return {
        archivedAt:
          conversations.find((row) => row.conversationId === conversationId)
            ?.archivedAt ?? null,
      };
    },
    onMutate: async (args) => {
      const conversationQueries = { queryKey: ["dashboard", "conversations"] };
      const detailQueryKey = threadDetailQueryKey(conversationId);
      const archivedQueryKey = archivedThreadQueryKey(conversationId);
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
      // Snapshot from any loaded feed, including archived-only fixtures that
      // were never archived through this client session.
      const archivedSnapshot =
        buildArchivedThreadSnapshot(previousFeeds, conversationId) ??
        previousArchivedSnapshot;

      for (const [queryKey, feed] of previousFeeds) {
        if (!feed) continue;
        const conversationExists = Boolean(
          findFeedRow(threadFeedCacheRows(feed), conversationId),
        );
        const feedStatus = threadFeedStatus(queryKey);
        const shouldRestore =
          !args.archived &&
          !conversationExists &&
          Boolean(archivedSnapshot) &&
          feedStatus !== "archived";
        const restoreParentId = archivedSnapshot?.parentConversationId;
        queryClient.setQueryData<ThreadFeedCache>(
          queryKey,
          mapThreadFeedCache(feed, (pageRows, first) => {
            const conversations = !shouldRestore
              ? patchFeedThread(pageRows, conversationId, viewerMarks)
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
            // The feed nests Threads under their root, so hide an archived
            // Thread there too.
            return args.archived
              ? withoutThreads(
                  conversations,
                  (thread) => thread.conversationId === conversationId,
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
        threadDetailQueryKey(conversationId),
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
          queryKey: archivedThreadQueryKey(conversationId),
        });
      }
      options?.onSuccess?.(result.archivedAt);
    },
    onSettled: async () => {
      await Promise.all([
        invalidateThreadFeeds(queryClient),
        // An archived Conversation leaves its Space's roll-up.
        invalidateMemberSpaces(queryClient),
        // Location and Person pages count and list archived Conversations.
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
  conversationId: string,
): ArchivedThreadSnapshot | undefined {
  let found: ReturnType<typeof findFeedRow>;
  const feedQueryHashes: string[] = [];
  for (const [queryKey, feed] of feeds) {
    const feedRow = feed
      ? findFeedRow(threadFeedCacheRows(feed), conversationId)
      : undefined;
    if (!feedRow) continue;
    found ??= feedRow;
    feedQueryHashes.push(JSON.stringify(queryKey));
  }
  return found
    ? {
        conversation: found.row,
        feedQueryHashes,
        parentConversationId: found.parentConversationId,
      }
    : undefined;
}

/**
 * Show a pending archive change on the conversation page before the server
 * confirms it.
 */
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

/** Drop matching Threads from the nested `threads` of rows, at any depth. */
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
