import { sql } from "drizzle-orm";
import { check, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";
import { juniorUsers } from "./users";

export const PUSH_TOKEN_KINDS = [
  "web",
  "apns",
  "apns_widget",
  "apns_live_activity_start",
  "apns_live_activity",
] as const;

export const juniorPushTokens = pgTable(
  "junior_push_tokens",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => juniorUsers.id, { onDelete: "cascade" }),
    kind: text("kind", { enum: PUSH_TOKEN_KINDS }).notNull(),
    address: text("address").notNull(),
    p256dh: text("p256dh"),
    auth: text("auth"),
    environment: text("environment", { enum: ["development", "production"] }),
    bundleId: text("bundle_id"),
    deviceName: text("device_name"),
    threadId: text("thread_id").references(() => juniorThreads.threadId, {
      onDelete: "cascade",
    }),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    uniqueIndex("junior_push_tokens_kind_address_uidx").on(
      table.kind,
      table.address,
    ),
    index("junior_push_tokens_user_idx").on(table.userId),
    index("junior_push_tokens_thread_idx")
      .on(table.threadId)
      .where(sql`${table.threadId} is not null`),
    check(
      "junior_push_tokens_kind_fields",
      sql`case ${table.kind}
        when 'web' then ${table.p256dh} is not null and ${table.auth} is not null and ${table.environment} is null and ${table.bundleId} is null and ${table.threadId} is null
        when 'apns' then ${table.environment} is not null and ${table.bundleId} is not null and ${table.p256dh} is null and ${table.auth} is null and ${table.threadId} is null
        when 'apns_widget' then ${table.environment} is not null and ${table.bundleId} is not null and ${table.p256dh} is null and ${table.auth} is null and ${table.threadId} is null
        when 'apns_live_activity_start' then ${table.environment} is not null and ${table.bundleId} is not null and ${table.p256dh} is null and ${table.auth} is null and ${table.threadId} is null
        when 'apns_live_activity' then ${table.environment} is not null and ${table.bundleId} is not null and ${table.p256dh} is null and ${table.auth} is null and ${table.threadId} is not null
        else false
      end`,
    ),
  ],
);
