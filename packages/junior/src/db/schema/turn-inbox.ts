import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  pgTable,
  text,
  uniqueIndex,
  uuid,
} from "drizzle-orm/pg-core";
import { legacyThreadKeysJsonb } from "./legacy-thread-keys-jsonb";
import type { MailboxDelivery } from "@/core/turn/place";
import { juniorThreads } from "./threads";
import { juniorIdentities } from "./identities";
import { timestamptz } from "./timestamps";
import { juniorTurns } from "./turns";

export type TurnDestination = Record<string, unknown>;

export type TurnSource = { kind: string; [field: string]: unknown };

export type TurnInputTraceContext = { trace: string; baggage?: string };

export const juniorTurnInbox = pgTable(
  "junior_turn_inbox",
  {
    id: uuid("id").primaryKey(),
    threadId: text("conversation_id").notNull(),
    actorIdentityId: text("actor_identity_id").references(
      () => juniorIdentities.id,
    ),
    source: legacyThreadKeysJsonb("source").$type<TurnSource>().notNull(),
    groupKey: text("group_key").notNull(),
    destination: legacyThreadKeysJsonb("destination").$type<TurnDestination>(),
    destinationKey: text("destination_key"),
    payload: legacyThreadKeysJsonb("payload")
      .$type<Record<string, unknown>>()
      .notNull(),
    idempotencyKey: text("idempotency_key").notNull(),
    traceContext:
      legacyThreadKeysJsonb("trace_context").$type<TurnInputTraceContext>(),
    turnId: uuid("turn_id").references(() => juniorTurns.id),
    delivery: text("delivery").$type<MailboxDelivery>().notNull(),
    sentAt: timestamptz("sent_at").notNull(),
    attemptedAt: timestamptz("attempted_at"),
    droppedAt: timestamptz("dropped_at"),
    heldAt: timestamptz("held_at"),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "junior_turn_inbox_conversation_id_fk",
      columns: [table.threadId],
      foreignColumns: [juniorThreads.threadId],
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
      table.threadId,
      table.idempotencyKey,
    ),
    index("junior_turn_inbox_turn_idx").on(table.turnId, table.createdAt),
    index("junior_turn_inbox_waiting_idx")
      .on(table.threadId, table.sentAt, table.createdAt, table.idempotencyKey)
      .where(sql`${table.turnId} is null and ${table.droppedAt} is null`),
    index("junior_turn_inbox_unplaced_idx")
      .on(table.createdAt)
      .where(sql`${table.turnId} is null and ${table.droppedAt} is null`),
  ],
);
