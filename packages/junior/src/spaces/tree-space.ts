import { eq, getTableName, isNotNull, sql, type SQL } from "drizzle-orm";
import { alias, type AnyPgColumn, type PgTable } from "drizzle-orm/pg-core";
import { juniorThreads } from "@/db/schema";
import { subqueries } from "@/db/subqueries";

export function isSpaceRoot(conversation: { spaceId: AnyPgColumn }): SQL {
  return isNotNull(conversation.spaceId);
}

export function rootSpaceIdSql(
  conversation: PgTable & {
    rootConversationId: AnyPgColumn;
    spaceId: AnyPgColumn;
  },
): SQL<string | null> {
  const outerRoot = sql`${sql.identifier(getTableName(conversation))}.${sql.identifier(conversation.rootConversationId.name)}`;
  return sql<string | null>`coalesce(${conversation.spaceId}, (
    select space_root.space_id
    from junior_conversations space_root
    where space_root.conversation_id = ${outerRoot}
  ))`;
}

const spaceRoot = alias(juniorThreads, "space_root_ids");

export function spaceRootIds(spaceId: string) {
  return subqueries
    .select({ id: spaceRoot.conversationId })
    .from(spaceRoot)
    .where(eq(spaceRoot.spaceId, spaceId));
}
