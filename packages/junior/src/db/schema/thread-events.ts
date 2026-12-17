import {
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
  type AnyPgColumn,
} from "drizzle-orm/pg-core";
import { legacyThreadKeysJsonb } from "./legacy-thread-keys-jsonb";
import { sql, type SQL } from "drizzle-orm";
import { juniorThreads } from "./threads";
import { juniorIdentities } from "./identities";
import { juniorTurns } from "./turns";
import { timestamptz } from "./timestamps";

export function outlineMessagePredicate(table: {
  payload: AnyPgColumn;
  type: AnyPgColumn;
}): SQL {
  return sql`${table.type} = 'message' and ${table.payload}->>'role' = 'user' and ${table.payload}->'meta'->>'eventType' is null and coalesce(${table.payload}->'meta'->>'explicitMention', 'true') <> 'false'`;
}

export const juniorThreadEvents = pgTable(
  "junior_thread_events",
  {
    threadId: text("thread_id").notNull(),
    seq: integer("seq").notNull(),
    historyVersion: integer("history_version").notNull(),
    schemaVersion: integer("schema_version").default(1).notNull(),
    idempotencyKey: text("idempotency_key"),
    type: text("type").notNull(),
    payload: legacyThreadKeysJsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull(),
    actorIdentityId: text("actor_identity_id").references(
      () => juniorIdentities.id,
    ),
    turnId: uuid("turn_id").references(() => juniorTurns.id, {
      onDelete: "set null",
    }),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_thread_events_thread_id_seq_pk",
      columns: [table.threadId, table.seq],
    }),
    foreignKey({
      name: "junior_thread_events_thread_id_fk",
      columns: [table.threadId],
      foreignColumns: [juniorThreads.threadId],
    }),
    index("junior_thread_events_history_version_idx").on(
      table.threadId,
      table.historyVersion,
      table.seq,
    ),
    index("junior_thread_events_type_idx").on(
      table.threadId,
      table.type,
      table.seq,
    ),
    index("junior_thread_events_plugin_report_idx")
      .on(
        sql`(${table.payload}->>'namespace')`,
        sql`(${table.payload}->>'name')`,
        table.createdAt,
      )
      .where(sql`${table.type} = 'structured_event'`),
    index("junior_thread_events_guardian_review_time_idx")
      .on(table.createdAt)
      .where(sql`${table.type} = 'guardian_action_reviewed'`),
    index("junior_thread_events_authorization_request_idx")
      .on(table.threadId, table.createdAt)
      .where(sql`${table.type} = 'authorization_requested'`),
    index("junior_thread_events_plugin_thread_idx")
      .on(
        table.threadId,
        sql`(${table.payload}->>'namespace')`,
        sql`(${table.payload}->>'name')`,
        table.seq,
      )
      .where(sql`${table.type} = 'structured_event'`),
    index("junior_thread_events_tool_start_idx")
      .on(table.threadId, sql`(${table.payload}->>'toolCallId')`)
      .where(sql`${table.type} = 'tool_execution_started'`),
    index("junior_thread_events_actor_identity_idx").on(
      table.actorIdentityId,
      table.threadId,
      table.seq,
    ),
    index("junior_thread_events_turn_idx")
      .on(table.turnId, table.seq)
      .where(sql`${table.turnId} is not null`),
    index("junior_thread_events_author_idx")
      .on(table.threadId, table.actorIdentityId, table.seq)
      .where(sql`${table.actorIdentityId} is not null`),
    index("junior_thread_events_message_role_idx")
      .on(
        table.threadId,
        sql`(${table.payload}->>'role')`,
        table.createdAt,
        table.seq,
      )
      .where(sql`${table.type} = 'message'`),
    index("junior_thread_events_message_role_seq_idx")
      .on(table.threadId, sql`(${table.payload}->>'role')`, table.seq)
      .where(sql`${table.type} = 'message'`),
    index("junior_thread_events_outline_idx")
      .on(table.threadId, table.seq)
      .where(outlineMessagePredicate(table)),
    index("junior_thread_events_message_search_idx")
      .using("gin", sql`to_tsvector('english', ${table.payload}->>'text')`)
      .where(sql`${table.type} = 'message'`),
    uniqueIndex("junior_thread_events_idempotency_idx").on(
      table.threadId,
      table.idempotencyKey,
    ),
  ],
);
