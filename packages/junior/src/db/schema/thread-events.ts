import {
  foreignKey,
  index,
  integer,
  jsonb,
  pgTable,
  primaryKey,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";
import { juniorThreads } from "./threads";
import { juniorIdentities } from "./identities";
import { juniorTurns } from "./turns";
import { timestamptz } from "./timestamps";

export const juniorThreadEvents = pgTable(
  "junior_conversation_events",
  {
    conversationId: text("conversation_id").notNull(),
    seq: integer("seq").notNull(),
    historyVersion: integer("history_version").notNull(),
    schemaVersion: integer("schema_version").default(1).notNull(),
    idempotencyKey: text("idempotency_key"),
    type: text("type").notNull(),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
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
      name: "junior_conversation_events_conversation_id_seq_pk",
      columns: [table.conversationId, table.seq],
    }),
    foreignKey({
      name: "junior_conversation_events_conversation_id_junior_conversations",
      columns: [table.conversationId],
      foreignColumns: [juniorThreads.conversationId],
    }),
    index("junior_conversation_events_history_version_idx").on(
      table.conversationId,
      table.historyVersion,
      table.seq,
    ),
    index("junior_conversation_events_type_idx").on(
      table.conversationId,
      table.type,
      table.seq,
    ),
    index("junior_conversation_events_plugin_report_idx")
      .on(
        sql`(${table.payload}->>'namespace')`,
        sql`(${table.payload}->>'name')`,
        table.createdAt,
      )
      .where(sql`${table.type} = 'structured_event'`),
    index("junior_conversation_events_guardian_review_time_idx")
      .on(table.createdAt)
      .where(sql`${table.type} = 'guardian_action_reviewed'`),
    index("junior_conversation_events_authorization_request_idx")
      .on(table.conversationId, table.createdAt)
      .where(sql`${table.type} = 'authorization_requested'`),
    index("junior_conversation_events_plugin_conversation_idx")
      .on(
        table.conversationId,
        sql`(${table.payload}->>'namespace')`,
        sql`(${table.payload}->>'name')`,
        table.seq,
      )
      .where(sql`${table.type} = 'structured_event'`),
    index("junior_conversation_events_tool_start_idx")
      .on(table.conversationId, sql`(${table.payload}->>'toolCallId')`)
      .where(sql`${table.type} = 'tool_execution_started'`),
    index("junior_conversation_events_actor_identity_idx").on(
      table.actorIdentityId,
      table.conversationId,
      table.seq,
    ),
    index("junior_conversation_events_turn_idx")
      .on(table.turnId, table.seq)
      .where(sql`${table.turnId} is not null`),
    index("junior_conversation_events_author_idx")
      .on(table.conversationId, table.actorIdentityId, table.seq)
      .where(sql`${table.actorIdentityId} is not null`),
    index("junior_conversation_events_message_role_idx")
      .on(
        table.conversationId,
        sql`(${table.payload}->>'role')`,
        table.createdAt,
        table.seq,
      )
      .where(sql`${table.type} = 'message'`),
    index("junior_conversation_events_message_role_seq_idx")
      .on(table.conversationId, sql`(${table.payload}->>'role')`, table.seq)
      .where(sql`${table.type} = 'message'`),
    index("junior_conversation_events_message_search_idx")
      .using("gin", sql`to_tsvector('english', ${table.payload}->>'text')`)
      .where(sql`${table.type} = 'message'`),
    uniqueIndex("junior_conversation_events_idempotency_idx").on(
      table.conversationId,
      table.idempotencyKey,
    ),
  ],
);
