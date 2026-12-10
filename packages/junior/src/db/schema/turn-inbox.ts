import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  jsonb,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import type { MailboxDelivery } from "@/core/turn/place";
import { juniorConversations } from "./conversations";
import { juniorIdentities } from "./identities";
import { timestamptz } from "./timestamps";
import { juniorTurns } from "./turns";

/**
 * Where the answer to an input goes, as its Source wrote it. Core stores it
 * and hands it back, and the host's Delivery reads it.
 */
export type TurnDestination = Record<string, unknown>;

/**
 * Where an input came from, as the host wrote it. `kind` names the source.
 * Core stores it and hands it back, and only the host reads it.
 */
export type TurnSource = { kind: string; [field: string]: unknown };

/**
 * The trace of the source request that sent an input, as the host's tracer
 * wrote it. Core stores it and does not read it.
 */
export type TurnInputTraceContext = { trace: string; baggage?: string };

/**
 * Inputs for a Conversation. An input with no `turn_id` waits for a Turn. A
 * row is read when the Conversation's history has an event with the
 * `idempotency_key` `inbox:<row id>`.
 */
export const juniorTurnInbox = pgTable(
  "junior_turn_inbox",
  {
    id: uuid("id").primaryKey(),
    conversationId: text("conversation_id").notNull(),
    // Null for input whose author has no Identity, such as a bot that is not
    // allowed to start Turns. Such input gets a Turn of its own.
    actorIdentityId: text("actor_identity_id").references(
      () => juniorIdentities.id,
    ),
    // Where the input came from. Core stores it and does not read it.
    source: jsonb("source").$type<TurnSource>().notNull(),
    // The host's grouping of inputs: an input joins only a Turn whose inputs
    // have the same key. Core compares it and never reads its parts.
    groupKey: text("group_key").notNull(),
    // Where the answer to the input goes, set by the code that sent it. Null
    // when the Conversation history is the only answer, as for the dashboard.
    destination: jsonb("destination").$type<TurnDestination>(),
    // The host's key for the exact place that the Destination names, such as
    // one Slack thread. Core copies it to outbox rows and never reads it.
    destinationKey: text("destination_key"),
    payload: jsonb("payload").$type<Record<string, unknown>>().notNull(),
    // The same key on every delivery of the input. The Source gives it, for
    // example the Slack message id or the `idempotencyKey` a web client sends.
    idempotencyKey: text("idempotency_key").notNull(),
    // The trace of the source request, so the Turn that takes the input
    // continues it.
    traceContext: jsonb("trace_context").$type<TurnInputTraceContext>(),
    // Null while the input waits for a Turn.
    turnId: uuid("turn_id").references(() => juniorTurns.id),
    // How the input treats a Turn that is running when the input is placed.
    delivery: text("delivery").$type<MailboxDelivery>().notNull(),
    // The time the source gives for the input, such as a Slack message ts.
    sentAt: timestamptz("sent_at").notNull(),
    // Set when an attempt of the Turn first claims it with the input unread. A
    // failed Turn drops these inputs and moves only inputs that arrived after
    // its last claim. It does not mean read.
    attemptedAt: timestamptz("attempted_at"),
    // Set when the host's rules drop a waiting input. It never gets a Turn.
    droppedAt: timestamptz("dropped_at"),
    // Unused: nothing reads or writes it now. It stays while the previous
    // release still reads it, and a later migration drops it after that
    // release.
    heldAt: timestamptz("held_at"),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "junior_turn_inbox_conversation_id_fk",
      columns: [table.conversationId],
      foreignColumns: [juniorConversations.conversationId],
    }).onDelete("cascade"),
    check(
      "junior_turn_inbox_payload_check",
      sql`jsonb_typeof(${table.payload}) = 'object'`,
    ),
    check(
      "junior_turn_inbox_delivery_check",
      sql`${table.delivery} in ('interrupt', 'steer', 'defer')`,
    ),
    check(
      "junior_turn_inbox_destination_key_check",
      sql`${table.destination} is null or ${table.destinationKey} is not null`,
    ),
    uniqueIndex("junior_turn_inbox_idempotency_idx").on(
      table.conversationId,
      table.idempotencyKey,
    ),
    // The inputs of a Turn, in order.
    index("junior_turn_inbox_turn_idx").on(table.turnId, table.createdAt),
    // Placement: the waiting inputs of a Conversation, in sent order.
    index("junior_turn_inbox_waiting_idx")
      .on(
        table.conversationId,
        table.sentAt,
        table.createdAt,
        table.idempotencyKey,
      )
      .where(sql`${table.turnId} is null and ${table.droppedAt} is null`),
    // Sweep: waiting inputs that no wake placed.
    index("junior_turn_inbox_unplaced_idx")
      .on(table.createdAt)
      .where(sql`${table.turnId} is null and ${table.droppedAt} is null`),
  ],
);
