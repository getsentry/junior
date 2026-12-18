import {
  boolean,
  integer,
  jsonb,
  text,
  pgTable,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import type { NotificationSchedule } from "@/chat/notifications/schedule";
import { timestamptz } from "./timestamps";

export const AUTO_ARCHIVE_DEFAULT_GRACE_HOURS = 24;
export const LIVE_ACTIVITY_DEFAULT_STALE_MINUTES = 60;

export const juniorUsers = pgTable(
  "junior_users",
  {
    id: text("id").primaryKey(),
    primaryEmail: text("primary_email").notNull(),
    primaryEmailNormalized: text("primary_email_normalized").notNull(),
    displayName: text("display_name"),
    timezone: text("timezone"),
    customization: text("customization"),
    notificationSchedule: jsonb(
      "notification_schedule",
    ).$type<NotificationSchedule>(),
    isAdmin: boolean("is_admin").notNull().default(false),
    autoArchiveDefault: boolean("auto_archive_default")
      .notNull()
      .default(false),
    autoArchiveGraceHours: integer("auto_archive_grace_hours")
      .notNull()
      .default(AUTO_ARCHIVE_DEFAULT_GRACE_HOURS),
    liveActivityPinnedThreads: boolean("live_activity_pinned_threads")
      .notNull()
      .default(false),
    liveActivityStaleMinutes: integer("live_activity_stale_minutes")
      .notNull()
      .default(LIVE_ACTIVITY_DEFAULT_STALE_MINUTES),
    preferences: jsonb("preferences")
      .$type<Record<string, unknown>>()
      .notNull()
      .default({}),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("junior_users_primary_email_normalized_uidx").on(
      table.primaryEmailNormalized,
    ),
  ],
);
