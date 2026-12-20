import { sql, type SQL } from "drizzle-orm";
import {
  bigint,
  check,
  index,
  jsonb,
  pgTable,
  text,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { juniorAutomationRuns } from "./automation-runs";
import { juniorDestinations } from "./destinations";
import { juniorIdentities } from "./identities";
import type { EventAutomationRecord } from "@/automations/events/types";
import type { ScheduledAutomationRecord } from "@/automations/schedules/types";

export function automationSearchDocument(table: {
  identifier: AnyPgColumn;
  instruction: AnyPgColumn;
  kind: AnyPgColumn;
  namespace: AnyPgColumn;
  record: AnyPgColumn;
  skill: AnyPgColumn;
  title: AnyPgColumn;
}): SQL {
  return sql`(setweight(to_tsvector('simple', coalesce(${table.title}, '')), 'A') || setweight(to_tsvector('simple', coalesce(${table.instruction}, '') || ' ' || coalesce(${table.skill}, '') || ' ' || case when ${table.kind} = 'event' then coalesce(${table.identifier}, '') || ' ' || coalesce(${table.record}->'trigger'->>'label', '') || ' ' || coalesce(${table.namespace}, '') else '' end), 'B'))`;
}

export function automationFuzzyTitle(table: { title: AnyPgColumn }): SQL {
  return sql`lower(coalesce(${table.title}, ''))`;
}

export const juniorAutomations = pgTable(
  "junior_automations",
  {
    id: text("id").primaryKey(),
    kind: text("kind").$type<"scheduled" | "event">().notNull(),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    destinationId: text("destination_id")
      .notNull()
      .references(() => juniorDestinations.id),
    creatorSlackUserId: text("creator_slack_user_id").notNull(),
    creatorIdentityId: text("creator_identity_id")
      .notNull()
      .references(() => juniorIdentities.id),
    status: text("status")
      .$type<"active" | "blocked" | "paused" | "completed" | "deleted">()
      .notNull(),
    statusReason: text("status_reason"),
    title: text("title"),
    instruction: text("instruction"),
    skill: text("skill"),
    createdAtMs: bigint("created_at_ms", { mode: "number" }).notNull(),
    nextRunAtMs: bigint("next_run_at_ms", { mode: "number" }),
    runNowAtMs: bigint("run_now_at_ms", { mode: "number" }),
    lastRunId: text("last_run_id").references(
      (): AnyPgColumn => juniorAutomationRuns.id,
      { onDelete: "set null" },
    ),
    alertRecoveredAtMs: bigint("alert_recovered_at_ms", { mode: "number" }),
    namespace: text("namespace"),
    identifier: text("identifier"),
    record: jsonb("record")
      .$type<ScheduledAutomationRecord | EventAutomationRecord>()
      .notNull(),
  },
  (table) => [
    check(
      "junior_automations_kind_check",
      sql`${table.kind} in ('scheduled', 'event')`,
    ),
    check(
      "junior_automations_status_check",
      sql`${table.status} in ('active', 'blocked', 'paused', 'completed', 'deleted')`,
    ),
    check(
      "junior_automations_task_check",
      sql`(${table.instruction} is null) <> (${table.skill} is null)`,
    ),
    check(
      "junior_automations_record_check",
      sql`jsonb_typeof(${table.record}) = 'object'`,
    ),
    check(
      "junior_automations_trigger_check",
      sql`(${table.kind} = 'scheduled' and ${table.namespace} is null and ${table.identifier} is null) or (${table.kind} = 'event' and ${table.namespace} is not null and ${table.nextRunAtMs} is null and ${table.runNowAtMs} is null and ${table.status} <> 'completed')`,
    ),
    index("junior_automations_team_idx")
      .on(table.teamId, table.createdAtMs, table.id)
      .where(sql`${table.status} <> 'deleted'`),
    index("junior_automations_creator_identity_idx").on(
      table.creatorIdentityId,
      table.createdAtMs,
      table.id,
    ),
    index("junior_automations_creator_slack_idx")
      .on(table.teamId, table.creatorSlackUserId)
      .where(sql`${table.status} <> 'deleted'`),
    index("junior_automations_last_run_idx").on(table.lastRunId),
    index("junior_automations_run_now_due_idx")
      .on(table.runNowAtMs, table.createdAtMs, table.id)
      .where(
        sql`${table.status} = 'active' AND ${table.runNowAtMs} IS NOT NULL`,
      ),
    index("junior_automations_next_run_due_idx")
      .on(table.nextRunAtMs, table.createdAtMs, table.id)
      .where(
        sql`${table.status} = 'active' AND ${table.nextRunAtMs} IS NOT NULL`,
      ),
    index("junior_automations_skill_idx")
      .on(table.skill, table.createdAtMs, table.id)
      .where(sql`${table.status} <> 'deleted' AND ${table.skill} IS NOT NULL`),
    index("junior_automations_match_idx")
      .on(table.namespace, table.identifier, table.createdAtMs, table.id)
      .where(sql`${table.status} <> 'deleted'`),
    index("junior_automations_search_idx")
      .using("gin", automationSearchDocument(table))
      .where(sql`${table.status} <> 'deleted'`),
    index("junior_automations_title_trgm_idx")
      .using("gin", sql`${automationFuzzyTitle(table)} gin_trgm_ops`)
      .where(sql`${table.status} <> 'deleted'`),
  ],
);
