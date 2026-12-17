import { pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { timestamptz } from "./timestamps";

export const juniorDirectoryGroups = pgTable("junior_directory_groups", {
  groupEmail: text("group_email").primaryKey(),
  syncedBy: text("synced_by").notNull(),
  syncedAt: timestamptz("synced_at").notNull(),
});

export const juniorDirectoryGroupMembers = pgTable(
  "junior_directory_group_members",
  {
    groupEmail: text("group_email")
      .notNull()
      .references(() => juniorDirectoryGroups.groupEmail, {
        onDelete: "cascade",
      }),
    memberEmail: text("member_email").notNull(),
  },
  (table) => [primaryKey({ columns: [table.groupEmail, table.memberEmail] })],
);
