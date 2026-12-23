import { sql } from "drizzle-orm";
import {
  bigint,
  boolean,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
} from "drizzle-orm/pg-core";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { juniorAutomationVersions } from "./automation-versions";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { juniorAutomations } from "./automations";
import { juniorThreads } from "./threads";

export type AutomationRunStatus =
  | "pending"
  | "running"
  | "completed"
  | "failed"
  | "blocked"
  | "skipped"
  | "stopped";

export const juniorAutomationRuns = pgTable(
  "junior_automation_runs",
  {
    id: text("id").primaryKey(),
    automationId: text("automation_id")
      .notNull()
      .references(() => juniorAutomations.id, { onDelete: "cascade" }),
    threadId: text("conversation_id")
      .unique()
      .references(() => juniorThreads.threadId),
    status: text("status").$type<AutomationRunStatus>().notNull(),
    automationVersion: integer("automation_version"),
    scheduledForMs: bigint("scheduled_for_ms", { mode: "number" }),
    attempt: integer("attempt"),
    claimedAtMs: bigint("claimed_at_ms", { mode: "number" }),
    dispatchId: text("dispatch_id"),
    startedAtMs: bigint("started_at_ms", { mode: "number" }),
    completedAtMs: bigint("completed_at_ms", { mode: "number" }),
    errorMessage: text("error_message"),
    resultMessageTs: text("result_message_ts"),
    fromOutside: boolean("from_outside").default(false).notNull(),
    costMicroUsd: bigint("cost_micro_usd", { mode: "number" }),
  },
  (table) => [
    foreignKey({
      name: "junior_automation_runs_automation_version_fk",
      columns: [table.automationId, table.automationVersion],
      foreignColumns: [
        juniorAutomationVersions.automationId,
        juniorAutomationVersions.version,
      ],
    }),
    check(
      "junior_automation_runs_status_check",
      sql`${table.status} in ('pending', 'running', 'completed', 'failed', 'blocked', 'skipped', 'stopped')`,
    ),
    index("junior_automation_runs_automation_idx").on(
      table.automationId,
      table.completedAtMs,
    ),
    index("junior_automation_runs_completed_idx").on(table.completedAtMs),
    index("junior_automation_runs_conversation_idx").on(table.threadId),
    index("junior_automation_runs_incomplete_idx")
      .on(table.automationId, table.scheduledForMs)
      .where(sql`${table.status} in ('pending', 'running')`),
  ],
);
