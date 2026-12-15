import {
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { timestamptz } from "./timestamps";

export const juniorWorkspaces = pgTable(
  "junior_workspaces",
  {
    id: text("id").primaryKey(),
    name: text("name").notNull(),
    setupScript: text("setup_script").notNull().default(""),
    vcpus: integer("vcpus"),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [uniqueIndex("junior_workspaces_name_idx").on(table.name)],
);

export const juniorWorkspaceRepos = pgTable(
  "junior_workspace_repos",
  {
    workspaceId: text("workspace_id")
      .notNull()
      .references(() => juniorWorkspaces.id, { onDelete: "cascade" }),
    provider: text("provider").notNull(),
    repo: text("repo").notNull(),
  },
  (table) => [
    primaryKey({ columns: [table.workspaceId, table.provider, table.repo] }),
  ],
);
