import { sql } from "drizzle-orm";
import { check, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { juniorAutomations } from "./automations";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";
import { juniorUsers } from "./users";

export const juniorLiveActivityFollows = pgTable(
  "junior_live_activity_follows",
  {
    userId: text("user_id")
      .notNull()
      .references(() => juniorUsers.id, { onDelete: "cascade" }),
    threadId: text("thread_id").references(() => juniorThreads.threadId, {
      onDelete: "cascade",
    }),
    automationId: text("automation_id").references(() => juniorAutomations.id, {
      onDelete: "cascade",
    }),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("junior_live_activity_follows_user_thread_uidx")
      .on(table.userId, table.threadId)
      .where(sql`${table.threadId} is not null`),
    uniqueIndex("junior_live_activity_follows_user_automation_uidx")
      .on(table.userId, table.automationId)
      .where(sql`${table.automationId} is not null`),
    index("junior_live_activity_follows_thread_idx")
      .on(table.threadId)
      .where(sql`${table.threadId} is not null`),
    index("junior_live_activity_follows_automation_idx")
      .on(table.automationId)
      .where(sql`${table.automationId} is not null`),
    check(
      "junior_live_activity_follows_target",
      sql`num_nonnulls(${table.threadId}, ${table.automationId}) = 1`,
    ),
  ],
);
