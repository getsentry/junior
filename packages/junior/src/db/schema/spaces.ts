import { index, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { juniorUsers } from "./users";
import { timestamptz } from "./timestamps";

export const juniorSpaces = pgTable(
  "junior_spaces",
  {
    id: text("id").primaryKey(),
    instructions: text("description"),
    createdByUserId: text("created_by_user_id")
      .notNull()
      .references(() => juniorUsers.id),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    index("junior_spaces_updated_idx").on(table.updatedAt.desc(), table.id),
  ],
);

export const juniorSpaceConfigurations = pgTable(
  "junior_space_configurations",
  {
    spaceId: text("space_id")
      .notNull()
      .references(() => juniorSpaces.id, { onDelete: "cascade" }),
    key: text("key").notNull(),
    value: text("value").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
    updatedByUserId: text("updated_by_user_id").references(
      () => juniorUsers.id,
      { onDelete: "set null" },
    ),
  },
  (table) => [
    primaryKey({
      name: "junior_space_configurations_space_key_pk",
      columns: [table.spaceId, table.key],
    }),
  ],
);
