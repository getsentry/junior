import { sql } from "drizzle-orm";
import {
  check,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { timestamptz } from "./timestamps";

type FileVisibility = "conversation" | "internal" | "public";

export const juniorFiles = pgTable(
  "junior_files",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    sha256: text("sha256").notNull(),
    ext: text("ext").notNull(),
    storageKey: text("storage_key").notNull(),
    contentType: text("content_type").notNull(),
    bytes: integer("bytes").notNull(),
    path: text("path"),
    visibility: text("visibility")
      .$type<FileVisibility>()
      .notNull()
      .default("conversation"),
    createdAt: timestamptz("created_at").notNull(),
    deleteRequestedAt: timestamptz("delete_requested_at"),
    expiresAt: timestamptz("expires_at"),
  },
  (table) => [
    check(
      "junior_files_visibility_check",
      sql`${table.visibility} in ('conversation', 'internal', 'public')`,
    ),
    check(
      "junior_files_path_visibility_check",
      sql`(${table.path} is null) = (${table.visibility} = 'public')`,
    ),
    uniqueIndex("junior_files_conversation_path_uidx").on(
      table.conversationId,
      table.path,
    ),
    uniqueIndex("junior_files_permanent_sha_uidx")
      .on(table.conversationId, table.sha256)
      .where(
        sql`${table.visibility} = 'public' and ${table.expiresAt} is null`,
      ),
    index("junior_files_gc_idx").on(table.deleteRequestedAt, table.createdAt),
    index("junior_files_conversation_idx").on(table.conversationId),
  ],
);
