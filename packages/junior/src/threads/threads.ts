import type { AppContext } from "@/app/context-types";
import { and, asc, desc, eq, isNotNull, isNull, notInArray } from "drizzle-orm";
import { isThread } from "@/threads/kind-behavior";
import type { JuniorDatabase } from "@/db/db";
import {
  threadAncestors,
  type ThreadTreeNode,
} from "@/threads/sql/thread-tree";
import { threadSubtree, threadSubtreeColumns } from "@/threads/sql/subtree";
import { juniorThreads } from "@/db/schema";
import { THREAD_FEED_THREAD_LIMIT, type ThreadFeedItem } from "./schema/feed";
import type { ThreadAccess } from "./access";
import { readFirstHumanMessageTexts } from "./first-message";
import { threadSummaryFromStoredThread } from "./summary";
import { threadFromRecordRow, selectThreadRecords } from "./record";
import { readThreadTreeStates } from "./tree-state";

/**
 * Find where a Thread nests: its nearest ancestor that is a listed row or a
 * Thread, and the listed row above it. A Thread under a Task moves up.
 * Returns undefined when an ancestor is archived, because an archive hides
 * its whole subtree.
 */
function findThreadPlacement(
  threadId: string,
  tree: ReadonlyMap<string, ThreadTreeNode>,
  rootIds: ReadonlySet<string>,
): { listedId: string; parentId: string } | undefined {
  let placement: string | undefined;
  for (const ancestor of threadAncestors(tree, threadId)) {
    if (rootIds.has(ancestor.conversationId)) {
      return {
        listedId: ancestor.conversationId,
        parentId: placement ?? ancestor.conversationId,
      };
    }
    if (ancestor.archivedAt) return undefined;
    if (isThread(ancestor)) placement ??= ancestor.conversationId;
  }
  return undefined;
}

/** The stored Threads of the listed roots, before access applies. */
type FeedThreadRecords = Awaited<ReturnType<typeof readFeedThreadRecords>>;

/**
 * Read the stored Threads under the listed rows for the feed, with their
 * read-time titles and each Thread's roll-up. It needs
 * no access, so it can start with the other feed reads. The caller passes only unarchived roots, so a root archive
 * hides its tree with no writes to the children.
 */
export async function readFeedThreadRecords(
  app: Pick<AppContext, "config" | "state">,
  db: JuniorDatabase,
  rootIds: string[],
) {
  if (rootIds.length === 0) return undefined;
  const rows = await selectThreadRecords(db)
    .innerJoin(
      threadSubtree(rootIds),
      eq(threadSubtreeColumns.conversationId, juniorThreads.conversationId),
    )
    .where(
      and(
        // A child Thread below a listed row. A Space's feed lists the
        // root's children, which have a parent too.
        eq(juniorThreads.kind, "thread"),
        isNotNull(juniorThreads.parentConversationId),
        notInArray(juniorThreads.conversationId, rootIds),
        isNull(juniorThreads.archivedAt),
      ),
    )
    .orderBy(
      desc(juniorThreads.lastActivityAt),
      asc(juniorThreads.conversationId),
    );
  if (rows.length === 0) return undefined;
  const threads = rows.map((row) => ({
    conversation: threadFromRecordRow(row),
    row,
  }));
  const [firstHumanMessageTexts, treeStates] = await Promise.all([
    readFirstHumanMessageTexts(
      db,
      threads.map(({ conversation }) => conversation),
    ),
    readThreadTreeStates(
      app,
      db,
      threads.map(({ conversation }) => conversation.conversationId),
    ),
  ]);
  return {
    firstHumanMessageTexts,
    rootIds: new Set(rootIds),
    threads,
    treeStates,
  };
}

/** The Threads that a feed row lists, and how many the cap left out. */
type FeedRowThreads = {
  omittedThreadCount: number;
  threads: ThreadFeedItem[];
};

/**
 * Nest the shown Threads of `readFeedThreadRecords` under their nearest shown
 * ancestor. A Thread shows when it and every ancestor have no
 * `archived_at`. A Thread uses the access of its root. `tree` holds the
 * trees of at least the listed roots. Each root lists at most
 * `THREAD_FEED_THREAD_LIMIT` Threads, depth first in activity order,
 * so a kept Thread always has its parent.
 */
export function nestFeedThreads(
  records: FeedThreadRecords,
  tree: ReadonlyMap<string, ThreadTreeNode>,
  accessByRoot: ReadonlyMap<string, ThreadAccess | undefined>,
): Map<string, FeedRowThreads> {
  if (!records) return new Map();
  const { firstHumanMessageTexts, rootIds, threads, treeStates } = records;
  const childrenByParent = new Map<string, ThreadFeedItem[]>();
  const placedByRoot = new Map<string, number>();
  for (const { conversation, row } of threads) {
    const placement = findThreadPlacement(
      conversation.conversationId,
      tree,
      rootIds,
    );
    if (!placement) continue;
    const { listedId, parentId } = placement;
    placedByRoot.set(listedId, (placedByRoot.get(listedId) ?? 0) + 1);
    // Thread usage covers only the Thread. Roots show tree totals.
    const summary = threadSummaryFromStoredThread({
      access: accessByRoot.get(listedId),
      conversation,
      durationMs: row.conversation.durationMs,
      firstHumanMessageText: firstHumanMessageTexts.get(
        conversation.conversationId,
      ),
      status: row.status,
      ...(row.conversation.usage
        ? { usage: row.conversation.usage }
        : undefined),
    });
    const siblings = childrenByParent.get(parentId) ?? [];
    siblings.push({
      ...summary,
      ...treeStates.get(conversation.conversationId),
    });
    childrenByParent.set(parentId, siblings);
  }
  // Parent edges are set once at create, so placements form a forest.
  const nest = (
    items: ThreadFeedItem[],
    budget: { left: number },
  ): ThreadFeedItem[] =>
    items.flatMap((item) => {
      if (budget.left === 0) return [];
      budget.left -= 1;
      const children = childrenByParent.get(item.conversationId);
      const nested = children ? nest(children, budget) : [];
      return [nested.length > 0 ? { ...item, threads: nested } : item];
    });
  return new Map(
    [...rootIds].flatMap((rootId) => {
      const children = childrenByParent.get(rootId);
      if (!children) return [];
      const budget = { left: THREAD_FEED_THREAD_LIMIT };
      const nested = nest(children, budget);
      const shown = THREAD_FEED_THREAD_LIMIT - budget.left;
      return [
        [
          rootId,
          {
            omittedThreadCount: (placedByRoot.get(rootId) ?? 0) - shown,
            threads: nested,
          },
        ],
      ];
    }),
  );
}
