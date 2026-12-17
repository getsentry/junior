import { sql } from "drizzle-orm";
import {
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
import { juniorThreadEvents } from "./thread-events";
import { timestamptz } from "./timestamps";
import type { TurnDestination } from "./turn-inbox";
import { juniorTurns } from "./turns";

export const juniorTurnOutbox = pgTable(
  "junior_turn_outbox",
  {
    id: uuid("id").primaryKey(),
    threadId: text("conversation_id").notNull(),
    turnId: uuid("turn_id")
      .notNull()
      .references(() => juniorTurns.id),
    eventSeq: integer("event_seq").notNull(),
    destination: legacyThreadKeysJsonb("destination")
      .$type<TurnDestination>()
      .notNull(),
    destinationKey: text("destination_key").notNull(),
    state: text("state")
      .$type<"pending" | "sent" | "failed" | "skipped">()
      .notNull(),
    attempts: integer("attempts").default(0).notNull(),
    nextAttemptAt: timestamptz("next_attempt_at"),
    providerMessageId: text("provider_message_id"),
    error: text("error"),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
    updatedAt: timestamptz("updated_at").defaultNow().notNull(),
    sentAt: timestamptz("sent_at"),
  },
  (table) => [
    foreignKey({
      name: "junior_turn_outbox_event_fk",
      columns: [table.threadId, table.eventSeq],
      foreignColumns: [juniorThreadEvents.threadId, juniorThreadEvents.seq],
    }).onDelete("cascade"),
    check(
      "junior_turn_outbox_state_check",
      sql`${table.state} in ('pending', 'sent', 'failed', 'skipped')`,
    ),
    check(
      "junior_turn_outbox_sent_check",
      sql`(${table.state} = 'sent') = (${table.sentAt} is not null)`,
    ),
    check("junior_turn_outbox_attempts_check", sql`${table.attempts} >= 0`),
    check(
      "junior_turn_outbox_destination_check",
      sql`jsonb_typeof(${table.destination}) = 'object'`,
    ),
    uniqueIndex("junior_turn_outbox_destination_idx").on(
      table.threadId,
      table.eventSeq,
      table.destinationKey,
    ),
    index("junior_turn_outbox_pending_idx")
      .on(table.createdAt)
      .where(sql`${table.state} = 'pending'`),
  ],
);
