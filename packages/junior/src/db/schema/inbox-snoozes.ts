import { sql } from "drizzle-orm";
import { check, index, pgTable, text, uniqueIndex } from "drizzle-orm/pg-core";
import { legacyThreadKeysJsonb } from "./legacy-thread-keys-jsonb";
import type { EventMatch } from "@sentry/junior-plugin-api";
import { juniorInboxItems } from "./inbox-items";
import { timestamptz } from "./timestamps";
import { juniorUsers } from "./users";

export type InboxSnoozeWakeReason =
  | { kind: "time" }
  | { eventType: string; identifier: string; kind: "event"; namespace: string };

export const juniorInboxSnoozes = pgTable(
  "junior_inbox_snoozes",
  {
    id: text("id").primaryKey(),
    userId: text("user_id")
      .notNull()
      .references(() => juniorUsers.id, { onDelete: "cascade" }),
    inboxItemId: text("inbox_item_id")
      .notNull()
      .references(() => juniorInboxItems.id, { onDelete: "cascade" }),
    state: text("state").$type<"snoozed" | "woken" | "cancelled">().notNull(),
    wakeReason:
      legacyThreadKeysJsonb("wake_reason").$type<InboxSnoozeWakeReason>(),
    createdAt: timestamptz("created_at").notNull(),
  },
  (table) => [
    check(
      "junior_inbox_snoozes_state_check",
      sql`${table.state} in ('snoozed', 'woken', 'cancelled')`,
    ),
    uniqueIndex("junior_inbox_snoozes_snoozed_uidx")
      .on(table.userId, table.inboxItemId)
      .where(sql`${table.state} = 'snoozed'`),
    index("junior_inbox_snoozes_settled_idx")
      .on(table.createdAt)
      .where(sql`${table.state} <> 'snoozed'`),
    index("junior_inbox_snoozes_inbox_item_idx").on(table.inboxItemId),
  ],
);

export const juniorInboxSnoozeTriggers = pgTable(
  "junior_inbox_snooze_triggers",
  {
    snoozeId: text("snooze_id")
      .notNull()
      .references(() => juniorInboxSnoozes.id, { onDelete: "cascade" }),
    outcome: text("outcome").$type<"wake" | "resolve">().notNull(),
    namespace: text("namespace").notNull(),
    identifier: text("identifier").notNull(),
    eventType: text("event_type").notNull(),
    match: legacyThreadKeysJsonb("match").$type<EventMatch>(),
  },
  (table) => [
    check(
      "junior_inbox_snooze_triggers_outcome_check",
      sql`${table.outcome} in ('wake', 'resolve')`,
    ),
    index("junior_inbox_snooze_triggers_event_idx").on(
      table.namespace,
      table.identifier,
      table.eventType,
    ),
    index("junior_inbox_snooze_triggers_snooze_idx").on(table.snoozeId),
  ],
);
