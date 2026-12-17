import { sql } from "drizzle-orm";
import {
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { legacyThreadKeysJsonb } from "./legacy-thread-keys-jsonb";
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
  "junior_thread_annotations",
  {
    threadId: text("thread_id").notNull(),
    plugin: text("plugin").notNull(),
    kind: text("kind").notNull(),
    key: text("key").notNull(),
    subjectKind: text("subject_kind"),
    subjectId: text("subject_id"),
    action: text("action").$type<AnnotationAction>(),
    title: text("title"),
    url: text("url"),
    annotation: legacyThreadKeysJsonb("annotation_json")
      .$type<StoredAnnotationJson>()
      .notNull(),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_thread_annotations_pk",
      columns: [table.threadId, table.plugin, table.kind, table.key],
    }),
    foreignKey({
      name: "junior_thread_annotations_thread_id_fk",
      columns: [table.threadId],
      foreignColumns: [juniorThreads.threadId],
    }).onDelete("cascade"),
    index("junior_thread_annotations_subject_idx")
      .on(table.subjectKind, table.subjectId, table.createdAt)
      .where(sql`${table.subjectKind} is not null`),
    index("junior_thread_annotations_object_id_idx")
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
