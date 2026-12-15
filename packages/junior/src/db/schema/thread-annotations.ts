import { sql } from "drizzle-orm";
import {
  foreignKey,
  index,
  jsonb,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import type {
  AnnotationAction,
  ThreadAnnotationInput,
} from "@sentry/junior-plugin-api";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";

export type StoredAnnotationJson = Pick<
  ThreadAnnotationInput,
  "key" | "kind" | "objectType"
>;

export const juniorThreadAnnotations = pgTable(
  "junior_conversation_annotations",
  {
    conversationId: text("conversation_id").notNull(),
    plugin: text("plugin").notNull(),
    kind: text("kind").notNull(),
    key: text("key").notNull(),
    subjectKind: text("subject_kind"),
    subjectId: text("subject_id"),
    action: text("action").$type<AnnotationAction>(),
    title: text("title"),
    url: text("url"),
    annotation: jsonb("annotation_json")
      .$type<StoredAnnotationJson>()
      .notNull(),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_conversation_annotations_pk",
      columns: [table.conversationId, table.plugin, table.kind, table.key],
    }),
    foreignKey({
      name: "junior_conversation_annotations_conversation_id_fk",
      columns: [table.conversationId],
      foreignColumns: [juniorThreads.conversationId],
    }).onDelete("cascade"),
    index("junior_conversation_annotations_subject_idx")
      .on(table.subjectKind, table.subjectId, table.createdAt)
      .where(sql`${table.subjectKind} is not null`),
    index("junior_conversation_annotations_object_id_idx")
      .on(
        table.plugin,
        sql`(${table.annotation} ->> 'objectId')`,
        table.createdAt,
      )
      .where(
        sql`${table.kind} = 'object' and (${table.annotation} ->> 'objectId') is not null`,
      ),
  ],
);
