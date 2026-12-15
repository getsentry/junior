import { sql } from "drizzle-orm";
import {
  doublePrecision,
  foreignKey,
  index,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { juniorThreads } from "./threads";
import { juniorIdentities } from "./identities";
import { timestamptz } from "./timestamps";

export const THREAD_METRICS = [
  "duration_ms",
  "total_tokens",
  "input_tokens",
  "output_tokens",
  "cached_input_tokens",
  "cache_creation_tokens",
  "reasoning_tokens",
  "cost_micro_usd",
] as const;

export type ThreadMetric = (typeof THREAD_METRICS)[number];

export const juniorThreadMetrics = pgTable(
  "junior_conversation_metrics",
  {
    conversationId: text("conversation_id").notNull(),
    runId: text("run_id").notNull(),
    metric: text("metric").$type<ThreadMetric>().notNull(),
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
      foreignColumns: [juniorThreads.conversationId],
    }),
    index("junior_conversation_metrics_actor_identity_occurred_at_idx").on(
      table.actorIdentityId,
      table.occurredAt,
    ),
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
