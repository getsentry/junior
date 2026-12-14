import { sql, type SQL } from "drizzle-orm";

export const threadSubtreeColumns = {
  conversationId: sql<string>`conversation_subtree.conversation_id`,
  scopeConversationId: sql<string>`conversation_subtree.scope_conversation_id`,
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
      select ${scope.conversationId}::text as scope_conversation_id, member.conversation_id
      from unnest(${sql.param(scope.memberIds)}::text[]) as member(conversation_id)
    ) conversation_subtree`;
  }
  const conversationIds = scope;
  const selectedIds = sql.join(
    conversationIds.map((conversationId) => sql`${conversationId}`),
    sql`, `,
  );
  return sql`(
    with recursive tree_member as materialized (
      select member.conversation_id, member.parent_conversation_id, member.root_conversation_id
      from junior_conversations member
      where member.root_conversation_id in (
        select selected.root_conversation_id
        from junior_conversations selected
        where selected.conversation_id in (${selectedIds})
          and selected.root_conversation_id is distinct from selected.conversation_id
      )
    ),
    walk(scope_conversation_id, conversation_id, root_conversation_id) as (
      select selected.conversation_id, selected.conversation_id, selected.root_conversation_id
      from junior_conversations selected
      where selected.conversation_id in (${selectedIds})
        and selected.root_conversation_id is distinct from selected.conversation_id
      union
      select walk.scope_conversation_id, child.conversation_id, child.root_conversation_id
      from tree_member child
      join walk
        on child.parent_conversation_id = walk.conversation_id
        and child.root_conversation_id = walk.root_conversation_id
    )
    select selected.conversation_id as scope_conversation_id, selected.conversation_id
    from junior_conversations selected
    where selected.conversation_id in (${selectedIds})
    union
    select selected.conversation_id, member.conversation_id
    from junior_conversations selected
    join junior_conversations member
      on member.root_conversation_id = selected.conversation_id
    where selected.conversation_id in (${selectedIds})
      and selected.root_conversation_id = selected.conversation_id
    union
    select scope_conversation_id, conversation_id from walk
  ) conversation_subtree`;
}

export function threadAncestorsOrSelf(selectedIds: SQL): SQL {
  return sql`(
    with recursive ancestor(conversation_id, parent_conversation_id) as (
      select selected.conversation_id, selected.parent_conversation_id
      from junior_conversations selected
      where selected.conversation_id in (${selectedIds})
      union
      select parent.conversation_id, parent.parent_conversation_id
      from junior_conversations parent
      join ancestor on parent.conversation_id = ancestor.parent_conversation_id
    )
    select conversation_id from ancestor
  )`;
}
