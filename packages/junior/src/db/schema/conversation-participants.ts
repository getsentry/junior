import { sql } from "drizzle-orm";
import {
  boolean,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { juniorConversations } from "./conversations";
import { juniorUsers } from "./users";
import { timestamptz } from "./timestamps";

/**
 * One Participant: a linked user on one root conversation. Rows come from
 * Turn Actors: the root Actor and the authors of Turn input messages, and
 * the root Actor again when their Identity gets its User later. Invites add
 * rows too, also the people that a Message mentions in a public root. Thread
 * context authors do not get a row. Access and feeds read only these rows.
 * A row that left keeps access but leaves the active feed.
 */
export const juniorConversationParticipants = pgTable(
  "junior_conversation_participants",
  {
    userId: text("user_id")
      .notNull()
      .references(() => juniorUsers.id),
    rootConversationId: text("root_conversation_id")
      .notNull()
      .references(() => juniorConversations.conversationId),
    lastMessageAt: timestamptz("last_message_at").notNull(),
    pinnedAt: timestamptz("pinned_at"),
    /**
     * The viewer's place for this pin in the Pinned section, from a drag
     * reorder. Null until the first reorder, and cleared on unpin and
     * re-pin. Null pins sort first, by activity.
     */
    pinPosition: integer("pin_position"),
    /**
     * Per-conversation auto-archive choice for this user. Null uses the
     * user's `autoArchiveDefault`.
     */
    autoArchive: boolean("auto_archive"),
    /**
     * Set when this user left the conversation. It stays out of their
     * active feed until they mention Junior in it again, join, or pin it.
     * The row keeps its access, so it is not deleted. The column keeps its
     * old name, so no migration renames it.
     */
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
    // The auto-archive sweep finds users who turned it on for one
    // conversation without reading every participant row.
    index("junior_conversation_participants_auto_archive_idx")
      .on(table.userId)
      .where(sql`${table.autoArchive}`),
    // The active feed excludes the roots that a person left with an
    // anti-join. Few rows have left, so this index stays small.
    index("junior_conversation_participants_unsubscribed_idx")
      .on(table.userId, table.rootConversationId)
      .where(sql`${table.leftAt} is not null`),
  ],
);
