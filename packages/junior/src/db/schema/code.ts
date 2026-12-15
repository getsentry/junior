import { sql, type SQL } from "drizzle-orm";
import {
  type AnyPgColumn,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { CodeChangeState } from "@sentry/junior-plugin-api";
import { timestamptz } from "./timestamps";

export function codeRepositorySearchDocument(table: {
  name: AnyPgColumn;
}): SQL {
  return sql`to_tsvector('simple', translate(${table.name}, '/', ' '))`;
}

export function codeChangeSearchDocument(table: {
  number: AnyPgColumn;
  title: AnyPgColumn;
}): SQL {
  return sql`to_tsvector('simple', ${table.number}::text || ' ' || coalesce(${table.title}, ''))`;
}

export const juniorCodeRepositories = pgTable(
  "junior_code_repositories",
  {
    id: uuid("id").primaryKey(),
    name: text("name").notNull(),
    provider: text("provider").notNull(),
    providerId: text("provider_id").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("junior_code_repositories_provider_id_idx").on(
      table.provider,
      table.providerId,
    ),
    index("junior_code_repositories_search_idx").using(
      "gin",
      codeRepositorySearchDocument(table),
    ),
  ],
);

export const juniorCodeChanges = pgTable(
  "junior_code_changes",
  {
    id: uuid("id").primaryKey(),
    closedAt: timestamptz("closed_at"),
    conversationIds: text("conversation_ids")
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    lastActivityAt: timestamptz("last_activity_at"),
    mergedAt: timestamptz("merged_at"),
    number: integer("number").notNull(),
    openedAt: timestamptz("opened_at").notNull(),
    provider: text("provider").notNull(),
    providerId: text("provider_id").notNull(),
    repositoryId: uuid("repository_id")
      .notNull()
      .references(() => juniorCodeRepositories.id, { onDelete: "cascade" }),
    requesterIdentityIds: text("requester_identity_ids")
      .array()
      .notNull()
      .default(sql`ARRAY[]::text[]`),
    state: text("state").$type<CodeChangeState>().notNull(),
    title: text("title"),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("junior_code_changes_provider_id_idx").on(
      table.provider,
      table.providerId,
    ),
    index("junior_code_changes_opened_at_idx").on(table.openedAt),
    index("junior_code_changes_merged_at_idx").on(table.mergedAt),
    index("junior_code_changes_closed_at_idx").on(table.closedAt),
    index("junior_code_changes_repository_state_idx").on(
      table.repositoryId,
      table.state,
      table.updatedAt.desc(),
    ),
    index("junior_code_changes_search_idx").using(
      "gin",
      codeChangeSearchDocument(table),
    ),
    index("junior_code_changes_conversation_ids_idx").using(
      "gin",
      table.conversationIds,
    ),
    index("junior_code_changes_requester_identity_ids_idx").using(
      "gin",
      table.requesterIdentityIds,
    ),
    index("junior_code_changes_open_idx")
      .on(table.id)
      .where(sql`${table.state} = 'open'`),
  ],
);
