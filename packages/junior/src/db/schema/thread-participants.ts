import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { juniorThreads } from "./threads";
import { juniorUsers } from "./users";
import { timestamptz } from "./timestamps";

export const juniorThreadParticipants = pgTable(
  "junior_conversation_participants",
  {
    userId: text("user_id")
      .notNull()
      .references(() => juniorUsers.id),
    rootConversationId: text("root_conversation_id")
      .notNull()
      .references(() => juniorThreads.conversationId),
    lastMessageAt: timestamptz("last_message_at").notNull(),
    pinnedAt: timestamptz("pinned_at"),
    pinPosition: integer("pin_position"),
    autoArchive: boolean("auto_archive"),
    leftAt: timestamptz("unsubscribed_at"),
  },
  (table) => [
    primaryKey({
      name: "junior_conversation_participants_user_root_pk",
      columns: [table.userId, table.rootConversationId],
    }),
    index("junior_conversation_participants_user_activity_idx").on(
      table.userId,
      table.lastMessageAt.desc(),
    ),
    index("junior_conversation_participants_root_idx").on(
      table.rootConversationId,
    ),
    index("junior_conversation_participants_auto_archive_idx")
      .on(table.userId)
      .where(sql`${table.autoArchive}`),
    index("junior_conversation_participants_unsubscribed_idx")
      .on(table.userId, table.rootConversationId)
      .where(sql`${table.leftAt} is not null`),
  ],
);
