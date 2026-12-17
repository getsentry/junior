import { index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { juniorThreads } from "./threads";
import { juniorUsers } from "./users";
import { timestamptz } from "./timestamps";

export const juniorLiveActivities = pgTable(
  "junior_live_activities",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => juniorUsers.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => juniorThreads.threadId, { onDelete: "cascade" }),
    token: text("token").notNull(),
    bundleId: text("bundle_id").notNull(),
    environment: text("environment", {
      enum: ["development", "production"],
    }).notNull(),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    uniqueIndex("junior_live_activities_token_uidx").on(table.token),
    index("junior_live_activities_thread_idx").on(table.threadId),
    index("junior_live_activities_user_idx").on(table.userId),
  ],
);
