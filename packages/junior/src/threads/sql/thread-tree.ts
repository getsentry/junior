import { and, eq, inArray, sql, SQL } from "drizzle-orm";
import type { ThreadKind } from "@/records/thread-values";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { threadKindOf } from "./thread-row";
import { nextDetailVersion } from "@/db/thread-detail-version";
import {
  threadAncestorsOrSelf,
  threadSubtree,
  threadSubtreeColumns,
} from "./subtree";

export type ThreadTreeNode = {
  archivedAt: Date | null;
  threadId: string;
  kind: ThreadKind;
  parentThreadId?: string;
  rootThreadId?: string;
};

export async function readThreadTrees(
  db: JuniorDatabase,
  threadIds: readonly string[],
): Promise<Map<string, ThreadTreeNode>> {
  if (threadIds.length === 0) return new Map();
  const rows = await db
    .select({
      archivedAt: juniorThreads.archivedAt,
      threadId: juniorThreads.threadId,
      kind: juniorThreads.kind,
      parentThreadId: juniorThreads.parentThreadId,
      rootThreadId: juniorThreads.rootThreadId,
    })
    .from(juniorThreads)
    .innerJoin(
      threadSubtree(threadIds),
      eq(threadSubtreeColumns.threadId, juniorThreads.threadId),
    );
  return new Map(
    rows.map((row) => [
      row.threadId,
      {
        archivedAt: row.archivedAt,
        threadId: row.threadId,
        kind: threadKindOf(row.kind, row.parentThreadId),
        ...(row.parentThreadId
          ? { parentThreadId: row.parentThreadId }
          : undefined),
        ...(row.rootThreadId ? { rootThreadId: row.rootThreadId } : undefined),
      },
    ]),
  );
}

export function threadAncestors<
  Node extends { threadId: string; parentThreadId?: string | null },
>(tree: ReadonlyMap<string, Node>, threadId: string): Node[] {
  const ancestors: Node[] = [];
  const seen = new Set([threadId]);
  let parentId = tree.get(threadId)?.parentThreadId;
  while (parentId && !seen.has(parentId)) {
    const parent = tree.get(parentId);
    if (!parent) break;
    ancestors.push(parent);
    seen.add(parentId);
    parentId = parent.parentThreadId;
  }
  return ancestors;
}

export async function readThreadPath(
  db: JuniorDatabase,
  threadId: string,
): Promise<string[]> {
  const rows = await db
    .select({
      threadId: juniorThreads.threadId,
      parentThreadId: juniorThreads.parentThreadId,
    })
    .from(juniorThreads)
    .where(
      sql`${juniorThreads.threadId} in ${threadAncestorsOrSelf(sql`${threadId}`)}`,
    );
  const tree = new Map(rows.map((row) => [row.threadId, row]));
  const ancestors = threadAncestors(tree, threadId);
  return [...ancestors.map((node) => node.threadId).reverse(), threadId];
}

export function threadDescendants(
  tree: ReadonlyMap<string, ThreadTreeNode>,
  threadId: string,
): ThreadTreeNode[] {
  const childrenByParent = new Map<string, ThreadTreeNode[]>();
  for (const node of tree.values()) {
    if (!node.parentThreadId) continue;
    const siblings = childrenByParent.get(node.parentThreadId) ?? [];
    siblings.push(node);
    childrenByParent.set(node.parentThreadId, siblings);
  }
  const descendants: ThreadTreeNode[] = [];
  const seen = new Set([threadId]);
  const pending = [threadId];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const child of childrenByParent.get(id) ?? []) {
      if (seen.has(child.threadId)) continue;
      seen.add(child.threadId);
      descendants.push(child);
      pending.push(child.threadId);
    }
  }
  return descendants;
}

export async function readAncestorAndDescendantIds(
  db: JuniorDatabase,
  threadId: string,
): Promise<string[]> {
  const [row] = await db
    .select({ rootThreadId: juniorThreads.rootThreadId })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  if (!row?.rootThreadId) return [threadId];
  const tree = await readThreadTrees(db, [row.rootThreadId]);
  const relatives = [
    ...threadAncestors(tree, threadId),
    ...threadDescendants(tree, threadId),
  ];
  return [threadId, ...relatives.map((node) => node.threadId)];
}

export async function setArchivedAt(
  db: JuniorDatabase,
  threads: readonly string[] | SQL,
  archivedAt: Date | null,
  guard?: SQL,
): Promise<string[]> {
  if (!(threads instanceof SQL) && threads.length === 0) return [];
  const updated = await db
    .update(juniorThreads)
    .set({ archivedAt, detailVersion: nextDetailVersion })
    .where(
      and(
        threads instanceof SQL
          ? threads
          : inArray(juniorThreads.threadId, [...threads]),
        guard,
      ),
    )
    .returning({ threadId: juniorThreads.threadId });
  return updated.map((row) => row.threadId);
}

export async function restoreArchivedPath(
  db: JuniorDatabase,
  threadId: string,
): Promise<void> {
  const [row] = await db
    .select({
      archivedAt: juniorThreads.archivedAt,
      parentThreadId: juniorThreads.parentThreadId,
      rootThreadId: juniorThreads.rootThreadId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId))
    .limit(1);
  if (!row) return;
  if (!row.parentThreadId || !row.rootThreadId) {
    if (row.archivedAt) await setArchivedAt(db, [threadId], null);
    return;
  }
  const tree = await readThreadTrees(db, [row.rootThreadId]);
  const node = tree.get(threadId);
  if (!node) return;
  await setArchivedAt(
    db,
    [node, ...threadAncestors(tree, threadId)]
      .filter((entry) => entry.archivedAt)
      .map((entry) => entry.threadId),
    null,
  );
}
