import { sql } from "drizzle-orm";
import {
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";

export const juniorAttachments = pgTable(
  "junior_attachments",
  {
    id: text("id").primaryKey(),
    kind: text("kind").notNull().default("file"),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => juniorThreads.conversationId, {
        onDelete: "cascade",
      }),
    storageProvider: text("storage_provider"),
    storageKey: text("storage_key"),
    provider: text("provider"),
    providerId: text("provider_id"),
    title: text("filename"),
    contentType: text("content_type"),
    bytes: integer("bytes"),
    url: text("url"),
    sha256: text("sha256"),
    visionSummary: text("vision_summary"),
    createdAt: timestamptz("created_at").notNull(),
    deleteRequestedAt: timestamptz("delete_requested_at"),
  },
  (table) => [
    index("junior_attachments_conversation_idx").on(table.conversationId),
    index("junior_attachments_provider_idx").on(
      table.conversationId,
      table.provider,
      table.providerId,
    ),
    index("junior_attachments_gc_idx").on(
      table.storageProvider,
      table.deleteRequestedAt,
      table.createdAt,
    ),
    uniqueIndex("junior_attachments_conversation_url_idx")
      .on(table.conversationId, table.url)
      .where(sql`${table.url} IS NOT NULL`),
  ],
);

export const juniorMessageAttachments = pgTable(
  "junior_message_attachments",
  {
    conversationId: text("conversation_id").notNull(),
    seq: integer("seq").notNull(),
    attachmentId: text("attachment_id").notNull(),
    position: integer("position"),
  },
  (table) => [
    primaryKey({
      name: "junior_message_attachments_pk",
      columns: [table.conversationId, table.seq, table.attachmentId],
    }),
  ],
);

export const juniorAttachmentUploads = pgTable(
  "junior_attachment_uploads",
  {
    id: text("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    userId: text("user_id").notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    storageProvider: text("storage_provider").notNull(),
    storageKey: text("storage_key").notNull(),
    filename: text("filename").notNull(),
    contentType: text("content_type").notNull(),
    bytes: integer("bytes").notNull(),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    index("junior_attachment_uploads_gc_idx").on(
      table.storageProvider,
      table.createdAt,
    ),
  ],
);
