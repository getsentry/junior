import { and, eq, inArray, SQL } from "drizzle-orm";
import type { ThreadKind } from "@/threads/store";
import type { JuniorDatabase } from "@/db/db";
import { juniorThreads } from "@/db/schema";
import { threadKindFromRow } from "./thread-row";
import { nextDetailVersion } from "./detail-version";
import { threadSubtree, threadSubtreeColumns } from "./subtree";

/** One Conversation in a tree, with the fields that archive rules read. */
export type ThreadTreeNode = {
  archivedAt: Date | null;
  conversationId: string;
  kind: ThreadKind;
  parentConversationId?: string;
  rootConversationId?: string;
};

/**
 * Read each given Conversation and every descendant at any depth. A root
 * reads its whole tree in one indexed read. A Space root's child reads only
 * its own subtree, not the root's whole tree.
 */
export async function readThreadTrees(
  db: JuniorDatabase,
  conversationIds: readonly string[],
): Promise<Map<string, ThreadTreeNode>> {
  if (conversationIds.length === 0) return new Map();
  const rows = await db
    .select({
      archivedAt: juniorThreads.archivedAt,
      conversationId: juniorThreads.conversationId,
      kind: juniorThreads.kind,
      parentConversationId: juniorThreads.parentConversationId,
      rootConversationId: juniorThreads.rootConversationId,
    })
    .from(juniorThreads)
    .innerJoin(
      threadSubtree(conversationIds),
      eq(threadSubtreeColumns.conversationId, juniorThreads.conversationId),
    );
  return new Map(
    rows.map((row) => [
      row.conversationId,
      {
        archivedAt: row.archivedAt,
        conversationId: row.conversationId,
        kind: threadKindFromRow(row),
        ...(row.parentConversationId
          ? { parentConversationId: row.parentConversationId }
          : undefined),
        ...(row.rootConversationId
          ? { rootConversationId: row.rootConversationId }
          : undefined),
      },
    ]),
  );
}

/** List the ancestors of one Conversation, nearest first, root last. */
export function threadAncestors(
  tree: ReadonlyMap<string, ThreadTreeNode>,
  conversationId: string,
): ThreadTreeNode[] {
  const ancestors: ThreadTreeNode[] = [];
  const seen = new Set([conversationId]);
  let parentId = tree.get(conversationId)?.parentConversationId;
  while (parentId && !seen.has(parentId)) {
    const parent = tree.get(parentId);
    if (!parent) break;
    ancestors.push(parent);
    seen.add(parentId);
    parentId = parent.parentConversationId;
  }
  return ancestors;
}

/** List every descendant of one Conversation, at any depth. */
export function threadDescendants(
  tree: ReadonlyMap<string, ThreadTreeNode>,
  conversationId: string,
): ThreadTreeNode[] {
  const childrenByParent = new Map<string, ThreadTreeNode[]>();
  for (const node of tree.values()) {
    if (!node.parentConversationId) continue;
    const siblings = childrenByParent.get(node.parentConversationId) ?? [];
    siblings.push(node);
    childrenByParent.set(node.parentConversationId, siblings);
  }
  const descendants: ThreadTreeNode[] = [];
  const seen = new Set([conversationId]);
  const pending = [conversationId];
  for (let id = pending.pop(); id !== undefined; id = pending.pop()) {
    for (const child of childrenByParent.get(id) ?? []) {
      if (seen.has(child.conversationId)) continue;
      seen.add(child.conversationId);
      descendants.push(child);
      pending.push(child.conversationId);
    }
  }
  return descendants;
}

/**
 * List one Conversation, its ancestors up to its root, and its descendants:
 * the Conversations whose work it serves or hands down. Its siblings are not
 * in the list.
 */
export async function readAncestorAndDescendantIds(
  db: JuniorDatabase,
  conversationId: string,
): Promise<string[]> {
  const [row] = await db
    .select({ rootConversationId: juniorThreads.rootConversationId })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId))
    .limit(1);
  if (!row?.rootConversationId) return [conversationId];
  const tree = await readThreadTrees(db, [row.rootConversationId]);
  const relatives = [
    ...threadAncestors(tree, conversationId),
    ...threadDescendants(tree, conversationId),
  ];
  return [conversationId, ...relatives.map((node) => node.conversationId)];
}

/**
 * Set or clear the shared archive and return the ids written. This is the
 * only write of `archived_at`. `conversations` names the rows by id or by a
 * condition. `guard` is a condition that each row must still meet when it is
 * written, so a stale read loses to a newer change.
 */
export async function setArchivedAt(
  db: JuniorDatabase,
  conversations: readonly string[] | SQL,
  archivedAt: Date | null,
  guard?: SQL,
): Promise<string[]> {
  if (!(conversations instanceof SQL) && conversations.length === 0) return [];
  const updated = await db
    .update(juniorThreads)
    .set({ archivedAt, detailVersion: nextDetailVersion })
    .where(
      and(
        conversations instanceof SQL
          ? conversations
          : inArray(juniorThreads.conversationId, [...conversations]),
        guard,
      ),
    )
    .returning({ conversationId: juniorThreads.conversationId });
  return updated.map((row) => row.conversationId);
}

/**
 * Restore one archived Conversation and its archived ancestors, so it shows
 * again. Its descendants keep their archive.
 */
export async function restoreArchivedPath(
  db: JuniorDatabase,
  conversationId: string,
): Promise<void> {
  const [row] = await db
    .select({
      archivedAt: juniorThreads.archivedAt,
      parentConversationId: juniorThreads.parentConversationId,
      rootConversationId: juniorThreads.rootConversationId,
    })
    .from(juniorThreads)
    .where(eq(juniorThreads.conversationId, conversationId))
    .limit(1);
  if (!row) return;
  // Most messages land in a root, so skip the tree read there.
  if (!row.parentConversationId || !row.rootConversationId) {
    if (row.archivedAt) await setArchivedAt(db, [conversationId], null);
    return;
  }
  const tree = await readThreadTrees(db, [row.rootConversationId]);
  const node = tree.get(conversationId);
  if (!node) return;
  await setArchivedAt(
    db,
    [node, ...threadAncestors(tree, conversationId)]
      .filter((entry) => entry.archivedAt)
      .map((entry) => entry.conversationId),
    null,
  );
}
