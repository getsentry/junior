import { sql, type SQL } from "drizzle-orm";

export const threadSubtreeColumns = {
  conversationId: sql<string>`thread_subtree.thread_id`,
  scopeConversationId: sql<string>`thread_subtree.scope_thread_id`,
} as const;

export type ThreadSubtreeMembers = {
  conversationId: string;
  memberIds: readonly string[];
};

export type ThreadSubtreeScope = readonly string[] | ThreadSubtreeMembers;

export function isEmptySubtreeScope(scope: ThreadSubtreeScope): boolean {
  return !("memberIds" in scope) && scope.length === 0;
}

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

export function threadAncestorsOrSelf(selectedIds: SQL): SQL {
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
