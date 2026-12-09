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

/** Who can read a file. Public rows serve without authentication. */
type FileVisibility = "conversation" | "internal" | "public";

/** Durable metadata for conversation-owned files and public images. */
export const juniorFiles = pgTable(
  "junior_files",
  {
    /** Row identity. A public row serves at `/public/artifacts/<id>.<ext>`. */
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    sha256: text("sha256").notNull(),
    ext: text("ext").notNull(),
    storageKey: text("storage_key").notNull(),
    contentType: text("content_type").notNull(),
    bytes: integer("bytes").notNull(),
    /**
     * Path under the Sandbox `files/` directory for a live file. Null for
     * a public frozen copy, such as a published image.
     */
    path: text("path"),
    visibility: text("visibility")
      .$type<FileVisibility>()
      .notNull()
      // A write that omits it gets the narrowest audience, never public.
      .default("conversation"),
    createdAt: timestamptz("created_at").notNull(),
    /** Set when the image is unpublished or the live file is deleted. */
    deleteRequestedAt: timestamptz("delete_requested_at"),
    /** When a public image stops serving. Null serves until unpublished. */
    expiresAt: timestamptz("expires_at"),
  },
  (table) => [
    check(
      "junior_files_visibility_check",
      sql`${table.visibility} in ('conversation', 'internal', 'public')`,
    ),
    // Live files have a path and are never public. Public rows are frozen
    // copies with no path.
    check(
      "junior_files_path_visibility_check",
      sql`(${table.path} is null) = (${table.visibility} = 'public')`,
    ),
    uniqueIndex("junior_files_conversation_path_uidx").on(
      table.conversationId,
      table.path,
    ),
    // One URL per conversation and bytes for images that do not expire.
    // An expiring image always gets its own row, so its expiry is never
    // shared with a URL that serves longer.
    uniqueIndex("junior_files_permanent_sha_uidx")
      .on(table.conversationId, table.sha256)
      .where(
        sql`${table.visibility} = 'public' and ${table.expiresAt} is null`,
      ),
    index("junior_files_gc_idx").on(table.deleteRequestedAt, table.createdAt),
    index("junior_files_conversation_idx").on(table.conversationId),
  ],
);
