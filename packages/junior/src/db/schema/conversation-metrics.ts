import { sql } from "drizzle-orm";
import {
  doublePrecision,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { juniorConversations } from "./conversations";
import { juniorIdentities } from "./identities";
import { timestamptz } from "./timestamps";

export const CONVERSATION_METRICS = [
  "duration_ms",
  "total_tokens",
  "input_tokens",
  "output_tokens",
  "cached_input_tokens",
  "cache_creation_tokens",
  "reasoning_tokens",
  // Whole micro-USD. A double holds every integer up to 2^53 exactly.
  "cost_micro_usd",
] as const;

export type ConversationMetric = (typeof CONVERSATION_METRICS)[number];

/**
 * One metric value for one Conversation Run. A Run is one Turn, so People
 * spend reads the Identity of the Turn Actor from these rows.
 */
export const juniorConversationMetrics = pgTable(
  "junior_conversation_metrics",
  {
    conversationId: text("conversation_id").notNull(),
    runId: text("run_id").notNull(),
    metric: text("metric").$type<ConversationMetric>().notNull(),
    // Null when the Turn has no resolved Actor Identity.
    actorIdentityId: text("actor_identity_id").references(
      () => juniorIdentities.id,
    ),
    value: doublePrecision("value").notNull(),
    occurredAt: timestamptz("occurred_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_conversation_metrics_conversation_id_run_id_metric_pk",
      columns: [table.conversationId, table.runId, table.metric],
    }),
    foreignKey({
      name: "junior_conversation_metrics_conversation_id_junior_conversation",
      columns: [table.conversationId],
      foreignColumns: [juniorConversations.conversationId],
    }),
    index("junior_conversation_metrics_actor_identity_occurred_at_idx").on(
      table.actorIdentityId,
      table.occurredAt,
    ),
    // Covers one person's sums of one metric over a time window, such as
    // their spend, so they scan only the index.
    index("junior_conversation_metrics_actor_metric_occurred_at_idx").on(
      table.actorIdentityId,
      table.metric,
      table.occurredAt,
      table.value,
    ),
    index("junior_conversation_metrics_occurred_at_metric_idx").on(
      table.occurredAt,
      table.metric,
    ),
    // Covers time-bounded reads of Turn duration, tokens, and cost, such as
    // the People list, so they scan only the index. Drizzle cannot declare
    // statistics, so `junior_conversation_metrics_utc_day_actor` lives only
    // in its migration.
    index("junior_conversation_metrics_turn_metric_occurred_at_idx")
      .on(
        table.metric,
        table.occurredAt,
        table.actorIdentityId,
        table.conversationId,
        table.value,
      )
      .where(
        sql`${table.metric} IN ('duration_ms', 'total_tokens', 'cost_micro_usd')`,
      ),
  ],
);
