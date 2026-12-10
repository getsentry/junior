import {
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { juniorConversationEvents } from "./conversation-events";
import { timestamptz } from "./timestamps";

/**
 * Searchable Conversation events that the embedding provider rejected for
 * their input. Such an event gets no vector, and no run sends it again, also
 * after a model change. It stays in keyword search. A purge that deletes the
 * event deletes its row.
 */
export const juniorConversationEventEmbeddingSkips = pgTable(
  "junior_conversation_event_embedding_skips",
  {
    conversationId: text("conversation_id").notNull(),
    seq: integer("seq").notNull(),
    // The provider error kind, such as `invalid_request`.
    reason: text("reason").notNull(),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_conversation_event_embedding_skips_pk",
      columns: [table.conversationId, table.seq],
    }),
    foreignKey({
      name: "junior_conversation_event_embedding_skips_event_fk",
      columns: [table.conversationId, table.seq],
      foreignColumns: [
        juniorConversationEvents.conversationId,
        juniorConversationEvents.seq,
      ],
    }).onDelete("cascade"),
  ],
);
