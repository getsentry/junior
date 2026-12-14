import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  pgSequence,
  pgTable,
  primaryKey,
  text,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import type { TodoStatus } from "@/chat/todos/types";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";
import { juniorUsers } from "./users";

export const juniorTodoVersionSeq = pgSequence("junior_todo_version_seq");

export function todoSearchDocument(table: { title: AnyPgColumn }): SQL {
  return sql`to_tsvector('simple', ${table.title})`;
}

export function todoFuzzyTitle(table: { title: AnyPgColumn }): SQL {
  return sql`lower(${table.title})`;
}

export const juniorTodos = pgTable(
  "junior_todos",
  {
    conversationId: text("conversation_id").notNull(),
    id: bigint("id", { mode: "number" }).notNull(),
    title: text("title").notNull(),
    notes: text("notes"),
    status: text("status").$type<TodoStatus>().notNull(),
    assigneeConversationId: text("assignee_conversation_id"),
    assigneeUserId: text("assignee_user_id").references(() => juniorUsers.id),
    version: bigint("version", { mode: "number" }).notNull(),
    changedByUserId: text("changed_by_user_id").references(
      () => juniorUsers.id,
    ),
    changedByConversationId: text("changed_by_conversation_id"),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_todos_pk",
      columns: [table.conversationId, table.id],
    }),
    foreignKey({
      name: "junior_todos_conversation_id_fk",
      columns: [table.conversationId],
      foreignColumns: [juniorThreads.conversationId],
    }).onDelete("cascade"),
    check(
      "junior_todos_status_check",
      sql`${table.status} in ('open', 'in_progress', 'done', 'dropped')`,
    ),
    check(
      "junior_todos_assignee_check",
      sql`${table.assigneeConversationId} is null or ${table.assigneeUserId} is null`,
    ),
    index("junior_todos_search_idx").using("gin", todoSearchDocument(table)),
    index("junior_todos_title_trgm_idx").using(
      "gin",
      sql`${todoFuzzyTitle(table)} gin_trgm_ops`,
    ),
  ],
);
