import { sql } from "drizzle-orm";
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { UsageTokens } from "@/usage-schema";
import { juniorConversations } from "./conversations";
import { timestamptz } from "./timestamps";

/**
 * Where a failed Turn stopped: a step ended it with `TurnFailedError`, its
 * step failed on each attempt, or its model request failed.
 */
export type TurnFailureCode =
  | "step_failed"
  | "attempts_exhausted"
  | "model_failed";

/**
 * Where a waiting Turn's step stopped: before its model request, or at a
 * tool call.
 */
export type TurnWaitKind = "before_request" | "tool_call";

/** The state of a Turn. */
export type TurnState =
  | "queued"
  | "running"
  | "waiting"
  | "completed"
  | "failed"
  | "cancelled";

/**
 * One row per Turn: its state and the lease of the invocation that runs its
 * current step. A lease covers one step, not the whole Turn. `lease_epoch`
 * goes up on every claim and cancel, so a worker that lost the lease cannot
 * commit.
 */
export const juniorTurns = pgTable(
  "junior_turns",
  {
    id: uuid("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    state: text("state").$type<TurnState>().notNull(),
    // Lower runs first. The scheduler sets it; core only sorts by it.
    priority: integer("priority").notNull(),
    stepSeq: integer("step_seq").default(0).notNull(),
    leaseEpoch: integer("lease_epoch").default(0).notNull(),
    leaseOwner: text("lease_owner"),
    leaseExpiresAt: timestamptz("lease_expires_at"),
    attempts: integer("attempts").default(0).notNull(),
    endReason: text("end_reason"),
    // Set only when the Turn fails: where it stopped, a short fixed label
    // for why, such as the kind of a failed model request, and the host's
    // reference to the failure.
    failureCode: text("failure_code").$type<TurnFailureCode>(),
    failureReason: text("failure_reason"),
    failureEventId: text("failure_event_id"),
    // Model replies that the Turn paid for but did not keep, such as a failed
    // reply before a retry. Its history holds the usage of every kept reply.
    discardedCostMicroUsd: bigint("discarded_cost_micro_usd", {
      mode: "number",
    })
      .default(0)
      .notNull(),
    // Token counts only. The cost is in `discarded_cost_micro_usd`.
    discardedTokens: jsonb("discarded_tokens").$type<UsageTokens>(),
    // No code reads or writes it. It stays until no deployed code reads it.
    staleReplyInputTokens: integer("stale_reply_input_tokens"),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
    updatedAt: timestamptz("updated_at").defaultNow().notNull(),
    // Set by the first claim. A Turn that ends while queued never starts.
    startedAt: timestamptz("started_at"),
    // When the current step's claim took the lease. Null while no step runs.
    stepStartedAt: timestamptz("step_started_at"),
    // The time that the Turn's steps ran, summed when each lease ends. Waits
    // and time in the queue do not count.
    activeMs: bigint("active_ms", { mode: "number" }).default(0).notNull(),
    endedAt: timestamptz("ended_at"),
    // When core sent the Turn-ended message. Null on an ended Turn until a
    // send succeeds, so a later wake or the sweep sends it again.
    endPublishedAt: timestamptz("end_published_at"),
    // Deliveries of the Turn-ended message to the work that the next Turn
    // waits for, so its last allowed try can tell that it is the last.
    endHandleAttempts: integer("end_handle_attempts").default(0).notNull(),
    // When that work finished, or gave up on its last try. Null until then.
    // The Conversation's next Turn does not start before it is set.
    endHandledAt: timestamptz("end_handled_at"),
    // A queued Turn is not claimed before this time, such as during a retry
    // backoff.
    notBefore: timestamptz("not_before"),
    // A waiting Turn holds no lease and blocks no other Turn. It waits until
    // any of these opaque reasons clears, or until `wait_until`, which is
    // `infinity` for a wait with no end. Core only compares the reasons.
    waitReasons: jsonb("wait_reasons").$type<string[]>(),
    waitUntil: timestamptz("wait_until"),
    // Where the waiting step stopped. Placement lets an input join only a
    // Turn that waits at a tool call.
    waitKind: text("wait_kind").$type<TurnWaitKind>(),
    // Reasons that cleared while the Turn was queued or running, before it
    // could wait on them. Its next step that asks to wait reads them and
    // sets them to null.
    clearedWaitReasons: jsonb("cleared_wait_reasons").$type<string[]>(),
    // Reasons whose clear queued the Turn again. The host's prompt layout
    // reads them on the next step. Its next commit sets them to null.
    resumedWaitReasons: jsonb("resumed_wait_reasons").$type<string[]>(),
  },
  (table) => [
    foreignKey({
      name: "junior_turns_conversation_id_fk",
      columns: [table.conversationId],
      foreignColumns: [juniorConversations.conversationId],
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
    // A lease exists exactly while a step runs.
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
    // At most one running Turn per Conversation. More Turns can wait queued.
    uniqueIndex("junior_turns_running_conversation_idx")
      .on(table.conversationId)
      .where(sql`${table.state} = 'running'`),
    // The next queued Turn of a Conversation.
    index("junior_turns_queued_priority_idx")
      .on(table.conversationId, table.priority, table.createdAt)
      .where(sql`${table.state} = 'queued'`),
    // Sweeper: steps whose invocation died.
    index("junior_turns_running_lease_idx")
      .on(table.leaseExpiresAt)
      .where(sql`${table.state} = 'running'`),
    // Sweeper: queued Turns whose queue message was lost.
    index("junior_turns_queued_updated_idx")
      .on(table.updatedAt)
      .where(sql`${table.state} = 'queued'`),
    // The waiting Turns of a Conversation.
    index("junior_turns_waiting_conversation_idx")
      .on(table.conversationId)
      .where(sql`${table.state} = 'waiting'`),
    // Sweeper: waits past their `wait_until`.
    index("junior_turns_waiting_until_idx")
      .on(table.waitUntil)
      .where(sql`${table.state} = 'waiting'`),
    // Ended Turns whose Turn-ended message is not sent: each wake's lookup
    // and the sweep's.
    index("junior_turns_end_unpublished_idx")
      .on(table.conversationId, table.endedAt)
      .where(
        sql`${table.endedAt} is not null and ${table.endPublishedAt} is null`,
      ),
    // Ended Turns whose Turn-ended work has not finished: each claim's
    // lookup and the sweep's. Few rows match at a time.
    index("junior_turns_end_unhandled_idx")
      .on(table.conversationId, table.endPublishedAt)
      .where(
        sql`${table.endedAt} is not null and ${table.endHandledAt} is null`,
      ),
  ],
);
