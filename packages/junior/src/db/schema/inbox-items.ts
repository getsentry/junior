import { sql, type SQL } from "drizzle-orm";
import {
  boolean,
  check,
  index,
  pgTable,
  pgView,
  primaryKey,
  text,
  type AnyPgColumn,
  uniqueIndex,
} from "drizzle-orm/pg-core";
import { legacyThreadKeysJsonb } from "./legacy-thread-keys-jsonb";
import type { InboxItemNoticeRequest, InboxItemRequest } from "@/inbox/request";
import type { UserInputAnswer } from "@/inbox/user-input-request";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";
import { juniorUsers } from "./users";

export function inboxItemSearchDocument(table: { body: AnyPgColumn }): SQL {
  return sql`setweight(to_tsvector('simple', ${table.body}), 'B')`;
}

export type InboxItemOwnerKind = "conversation" | "automation";

export const juniorInboxItems = pgTable(
  "junior_inbox_items",
  {
    id: text("id").primaryKey(),
    kind: text("kind").$type<"notice" | "action">().notNull(),
    status: text("status").$type<"open" | "done" | "dismissed">().notNull(),
    body: text("body"),
    request: legacyThreadKeysJsonb("request").$type<
      InboxItemRequest | InboxItemNoticeRequest
    >(),
    answer: legacyThreadKeysJsonb("answer").$type<UserInputAnswer>(),
    assignedToEveryone: boolean("assigned_to_everyone")
      .notNull()
      .default(false),
    subjectKind: text("subject_kind").notNull(),
    subjectId: text("subject_id").notNull(),
    ownerKind: text("owner_kind").$type<InboxItemOwnerKind>().notNull(),
    ownerId: text("owner_id").notNull(),
    addedByTurnId: text("added_by_turn_id"),
    closedAt: timestamptz("closed_at"),
    closedByUserId: text("closed_by_user_id").references(() => juniorUsers.id, {
      onDelete: "set null",
    }),
    closeReason: text("close_reason"),
    closeAction: text("close_action"),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    check(
      "junior_inbox_items_kind_check",
      sql`(${table.kind} = 'notice' and ${table.request} -> 'question' is null and ${table.answer} is null) or (${table.kind} = 'action' and (${table.request} -> 'question' is not null or (${table.subjectKind} <> 'reply' and ${table.answer} is null)))`,
    ),
    check(
      "junior_inbox_items_status_check",
      sql`(${table.status} = 'open' and ${table.closedAt} is null) or (${table.status} in ('done', 'dismissed') and ${table.closedAt} is not null)`,
    ),
    uniqueIndex("junior_inbox_items_open_subject_key_uidx")
      .on(table.subjectKind, table.subjectId)
      .where(sql`${table.status} = 'open'`),
    index("junior_inbox_items_status_idx").on(
      table.status,
      table.updatedAt,
      table.id,
    ),
    index("junior_inbox_items_closed_idx")
      .on(table.closedAt.desc().nullsFirst(), table.id.desc().nullsFirst())
      .where(sql`${table.status} <> 'open'`),
    index("junior_inbox_items_subject_idx").on(table.subjectId, table.status),
    index("junior_inbox_items_owner_idx").on(
      table.ownerId,
      table.ownerKind,
      table.status,
    ),
    index("junior_inbox_items_subject_kind_idx").on(
      table.subjectKind,
      table.status,
    ),
    index("junior_inbox_items_body_search_idx").using(
      "gin",
      inboxItemSearchDocument(table),
    ),
  ],
);

export const juniorInboxItemAssignees = pgTable(
  "junior_inbox_item_assignees",
  {
    itemId: text("item_id")
      .notNull()
      .references(() => juniorInboxItems.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => juniorUsers.id, { onDelete: "cascade" }),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.userId] }),
    index("junior_inbox_item_assignees_user_idx").on(table.userId),
  ],
);

export const juniorInboxItemThreads = pgTable(
  "junior_inbox_item_threads",
  {
    itemId: text("item_id")
      .notNull()
      .references(() => juniorInboxItems.id, { onDelete: "cascade" }),
    threadId: text("thread_id")
      .notNull()
      .references(() => juniorThreads.threadId, {
        onDelete: "cascade",
      }),
  },
  (table) => [
    primaryKey({ columns: [table.itemId, table.threadId] }),
    index("junior_inbox_item_threads_thread_idx").on(table.threadId),
  ],
);

export const juniorInboxItemSlackCards = pgTable(
  "junior_inbox_item_slack_cards",
  {
    itemId: text("item_id")
      .notNull()
      .references(() => juniorInboxItems.id, { onDelete: "cascade" }),
    threadId: text("conversation_id")
      .notNull()
      .references(() => juniorThreads.threadId, {
        onDelete: "cascade",
      }),
    teamId: text("team_id").notNull(),
    channelId: text("channel_id").notNull(),
    messageTs: text("message_ts").notNull(),
  },
  (table) => [primaryKey({ columns: [table.itemId, table.threadId] })],
);

export const juniorInboxItemDeliveries = pgTable(
  "junior_inbox_item_deliveries",
  {
    itemId: text("item_id")
      .notNull()
      .references(() => juniorInboxItems.id, { onDelete: "cascade" }),
    userId: text("user_id")
      .notNull()
      .references(() => juniorUsers.id, { onDelete: "cascade" }),
    channel: text("channel").$type<"slack" | "web_push">().notNull(),
    event: text("event").$type<"created" | "reply" | "wake">().notNull(),
    status: text("status").$type<"sent" | "skipped" | "cleared">().notNull(),
    skipReason: text("skip_reason"),
    createdAt: timestamptz("created_at").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      columns: [table.itemId, table.userId, table.channel, table.event],
    }),
    index("junior_inbox_item_deliveries_user_status_idx").on(
      table.userId,
      table.status,
      table.updatedAt,
    ),
  ],
);

export const juniorInboxItemHeads = pgView("junior_inbox_item_heads", {
  itemId: text("item_id").notNull(),
  ask: text("ask"),
  name: text("name"),
}).existing();
