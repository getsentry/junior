import { sql, type SQL } from "drizzle-orm";

/** Columns of the `thread_subtree` table that `threadSubtree` returns. */
export const threadSubtreeColumns = {
  conversationId: sql<string>`thread_subtree.thread_id`,
  scopeConversationId: sql<string>`thread_subtree.scope_thread_id`,
} as const;

/**
 * The members of one Thread's subtree, the Thread included, from
 * an earlier read of the same request. A read that gets them joins them
 * instead of walking the tree again.
 */
export type ThreadSubtreeMembers = {
  conversationId: string;
  memberIds: readonly string[];
};

/** The Threads whose subtrees a read covers, or one read subtree. */
export type ThreadSubtreeScope = readonly string[] | ThreadSubtreeMembers;

/** True when a scope selects no Thread, so a read skips its query. */
export function isEmptySubtreeScope(scope: ThreadSubtreeScope): boolean {
  return !("memberIds" in scope) && scope.length === 0;
}

/**
 * Return a joinable `thread_subtree` table. It maps each selected
 * Thread to itself and to each descendant child Thread at any
 * depth. Reports use it so that a total for a Thread always includes the
 * work of all its child agents.
 *
 * A descendant must have the same root as the selected Thread. Thus a
 * Thread that has no valid root gets only its own work. A selected root
 * gets every Thread that stores it as their root.
 */
export function threadSubtree(scope: ThreadSubtreeScope): SQL {
  if ("memberIds" in scope) {
    return sql`(
      select ${scope.conversationId}::text as scope_thread_id, member.thread_id
      from unnest(${sql.param(scope.memberIds)}::text[]) as member(thread_id)
    ) thread_subtree`;
  }
  const threadIds = scope;
  const selectedIds = sql.join(
    threadIds.map((threadId) => sql`${threadId}`),
    sql`, `,
  );
  // A root finds its tree with `junior_threads_root_idx`, in one
  // lookup. Only a child walks down by parent, since its tree is part of a
  // larger one. The walk starts from the selected children only, and reads
  // only the members of their roots' trees, which the root index finds.
  // Postgres guesses each recursive step at hundreds of rows, so a step that
  // reads `junior_threads` itself hashes the whole table on every
  // poll. A materialized set of tree members keeps the step that small.
  // UNION, not UNION ALL, so that bad parent links cannot loop forever, and
  // so a root shows once in its own tree.
  return sql`(
    with recursive tree_member as materialized (
      select member.thread_id, member.parent_thread_id, member.root_thread_id
      from junior_threads member
      where member.root_thread_id in (
        select selected.root_thread_id
        from junior_threads selected
        where selected.thread_id in (${selectedIds})
          and selected.root_thread_id is distinct from selected.thread_id
      )
    ),
    walk(scope_thread_id, thread_id, root_thread_id) as (
      select selected.thread_id, selected.thread_id, selected.root_thread_id
      from junior_threads selected
      where selected.thread_id in (${selectedIds})
        and selected.root_thread_id is distinct from selected.thread_id
      union
      select walk.scope_thread_id, child.thread_id, child.root_thread_id
      from tree_member child
      join walk
        on child.parent_thread_id = walk.thread_id
        and child.root_thread_id = walk.root_thread_id
    )
    select selected.thread_id as scope_thread_id, selected.thread_id
    from junior_threads selected
    where selected.thread_id in (${selectedIds})
    union
    select selected.thread_id, member.thread_id
    from junior_threads selected
    join junior_threads member
      on member.root_thread_id = selected.thread_id
    where selected.thread_id in (${selectedIds})
      and selected.root_thread_id = selected.thread_id
    union
    select scope_thread_id, thread_id from walk
  ) thread_subtree`;
}

/**
 * Return a subquery of the given Threads and each of their ancestors.
 * A list filter keeps the row that matches its own rules, so a match deep
 * in a tree finds its top-level Thread, such as a Space root's child.
 */
export function threadAncestorsOrSelf(selectedIds: SQL): SQL {
  // UNION, not UNION ALL, so that bad parent links cannot loop forever.
  return sql`(
    with recursive ancestor(thread_id, parent_thread_id) as (
      select selected.thread_id, selected.parent_thread_id
      from junior_threads selected
      where selected.thread_id in (${selectedIds})
      union
      select parent.thread_id, parent.parent_thread_id
      from junior_threads parent
      join ancestor on parent.thread_id = ancestor.parent_thread_id
    )
    select thread_id from ancestor
  )`;
}
