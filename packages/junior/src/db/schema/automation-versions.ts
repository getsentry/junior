import {
  bigint,
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { jsonb } from "./jsonb";
import { juniorAutomations } from "./automations";

export const juniorAutomationVersions = pgTable(
  "junior_automation_versions",
  {
    automationId: text("automation_id").notNull(),
    version: integer("version").notNull(),
    createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
    editedBy: jsonb("edited_by"),
    definition: jsonb("definition").notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_automation_versions_pk",
      columns: [table.automationId, table.version],
    }),
    foreignKey({
      name: "junior_automation_versions_automation_id_fk",
      columns: [table.automationId],
      foreignColumns: [juniorAutomations.id],
    }).onDelete("cascade"),
  ],
);
