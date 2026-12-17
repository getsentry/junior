import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { legacyThreadKeysJsonb } from "./legacy-thread-keys-jsonb";
import type { UsageTokens } from "@/usage-schema";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";

export type TurnFailureCode =
  | "step_failed"
  | "attempts_exhausted"
  | "model_failed";

export type TurnWaitKind = "before_request" | "tool_call";

export type TurnState =
  | "queued"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled";

export const juniorTurns = pgTable(
  "junior_turns",
  {
    id: uuid("id").primaryKey(),
    threadId: text("conversation_id").notNull(),
    state: text("state").$type<TurnState>().notNull(),
    priority: integer("priority").notNull(),
    stepSeq: integer("step_seq").default(0).notNull(),
    leaseEpoch: integer("lease_epoch").default(0).notNull(),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamptz("lease_expires_at"),
    attempts: integer("attempts").default(0).notNull(),
    endReason: text("end_reason"),
    failureCode: text("failure_code").$type<TurnFailureCode>(),
    failureReason: text("failure_reason"),
    failureEventId: text("failure_event_id"),
    discardedCostMicroUsd: bigint("discarded_cost_micro_usd", {
      mode: "number",
    })
      .default(0)
      .notNull(),
    discardedTokens:
      legacyThreadKeysJsonb("discarded_tokens").$type<UsageTokens>(),
    staleReplyInputTokens: integer("stale_reply_input_tokens"),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
    updatedAt: timestamptz("updated_at").defaultNow().notNull(),
    startedAt: timestamptz("started_at"),
    stepStartedAt: timestamptz("step_started_at"),
    activeMs: bigint("active_ms", { mode: "number" }).default(0).notNull(),
    endedAt: timestamptz("ended_at"),
    endPublishedAt: timestamptz("end_published_at"),
    endHandleAttempts: integer("end_handle_attempts").default(0).notNull(),
    endHandledAt: timestamptz("end_handled_at"),
    notBefore: timestamptz("not_before"),
    waitReasons: legacyThreadKeysJsonb("wait_reasons").$type<string[]>(),
    waitUntil: timestamptz("wait_until"),
    waitKind: text("wait_kind").$type<TurnWaitKind>(),
    clearedWaitReasons: legacyThreadKeysJsonb("cleared_wait_reasons").$type<
      string[]
    >(),
    resumedWaitReasons: legacyThreadKeysJsonb("resumed_wait_reasons").$type<
      string[]
    >(),
  },
  (table) => [
    foreignKey({
      name: "junior_turns_conversation_id_fk",
      columns: [table.threadId],
      foreignColumns: [juniorThreads.threadId],
    }).onDelete("cascade"),
    check(
      "junior_turns_state_check",
      sql`${table.state} in ('queued', 'running', 'waiting', 'completed', 'failed', 'cancelled')`,
    ),
    check(
      "junior_turns_wait_check",
      sql`(${table.state} = 'waiting') = (${table.waitReasons} is not null) and (${table.state} = 'waiting') = (${table.waitUntil} is not null)`,
    ),
    check(
      "junior_turns_wait_kind_check",
      sql`(${table.state} = 'waiting') = (${table.waitKind} is not null)`,
    ),
    check(
      "junior_turns_lease_check",
      sql`(${table.state} = 'running') = (${table.leaseOwner} is not null) and (${table.state} = 'running') = (${table.leaseExpiresAt} is not null)`,
    ),
    check(
      "junior_turns_ended_check",
      sql`(${table.state} in ('completed', 'failed', 'cancelled')) = (${table.endedAt} is not null)`,
    ),
    check(
      "junior_turns_counters_check",
      sql`${table.stepSeq} >= 0 and ${table.leaseEpoch} >= 0 and ${table.attempts} >= 0`,
    ),
    check("junior_turns_priority_check", sql`${table.priority} >= 0`),
    uniqueIndex("junior_turns_running_conversation_idx")
      .on(table.threadId)
      .where(sql`${table.state} = 'running'`),
    index("junior_turns_queued_priority_idx")
      .on(table.threadId, table.priority, table.createdAt)
      .where(sql`${table.state} = 'queued'`),
    index("junior_turns_running_lease_idx")
      .on(table.leaseExpiresAt)
      .where(sql`${table.state} = 'running'`),
    index("junior_turns_queued_updated_idx")
      .on(table.updatedAt)
      .where(sql`${table.state} = 'queued'`),
    index("junior_turns_waiting_conversation_idx")
      .on(table.threadId)
      .where(sql`${table.state} = 'waiting'`),
    index("junior_turns_open_conversation_idx")
      .on(table.threadId)
      .where(sql`${table.state} in ('queued', 'running', 'waiting')`),
    index("junior_turns_waiting_until_idx")
      .on(table.waitUntil)
      .where(sql`${table.state} = 'waiting'`),
    index("junior_turns_end_unpublished_idx")
      .on(table.threadId, table.endedAt)
      .where(
        sql`${table.endedAt} is not null and ${table.endPublishedAt} is null`,
      ),
    index("junior_turns_end_unhandled_idx")
      .on(table.threadId, table.endPublishedAt)
      .where(
        sql`${table.endedAt} is not null and ${table.endHandledAt} is null`,
      ),
  ],
);
