import {
  eq,
  getTableName,
  isNotNull,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { alias, type AnyPgColumn, type PgTable } from "drizzle-orm/pg-core";
import { getDb } from "@/chat/db";
import { juniorConversations } from "@/db/schema";

/**
 * Match a Space's root Conversation (`design/spaces.md`), of any kind. Only
 * a root stores a Space (`junior_conversations_space_root_check`), so a
 * stored Space marks the root.
 */
export function isSpaceRoot(conversation: { spaceId: AnyPgColumn }): SQL {
  return isNotNull(conversation.spaceId);
}

/**
 * SQL for the Space of a Conversation. Only a Space's root stores its Space,
 * and every Conversation in a Space has that root as its tree root, so it
 * reads the Space of its root.
 */
export function rootSpaceIdSql(
  conversation: PgTable & {
    rootConversationId: AnyPgColumn;
    spaceId: AnyPgColumn;
  },
): SQL<string | null> {
  // A single-table select writes its fields without the table name, and an
  // unqualified root id would read the subquery's own row. Name the table.
  const outerRoot = sql`${sql.identifier(getTableName(conversation))}.${sql.identifier(conversation.rootConversationId.name)}`;
  return sql<string | null>`coalesce(${conversation.spaceId}, (
    select space_root.space_id
    from junior_conversations space_root
    where space_root.conversation_id = ${outerRoot}
  ))`;
}

const spaceRoot = alias(juniorConversations, "space_root_ids");

/**
 * The id of a Space's root, as a subquery. Its children are the Space's
 * top-level Conversations.
 */
export function spaceRootIds(spaceId: string) {
  return getDb()
    .select({ id: spaceRoot.conversationId })
    .from(spaceRoot)
    .where(eq(spaceRoot.spaceId, spaceId));
}

/** True when the Conversation with this id is a Space's root. */
export function isSpaceRootSql(conversationId: SQLWrapper): SQL<boolean> {
  return sql<boolean>`exists (
    select 1
    from junior_conversations space_parent
    where space_parent.conversation_id = ${conversationId}
      and space_parent.space_id is not null
  )`;
}
