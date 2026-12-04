import { foreignKey, pgTable, text } from "drizzle-orm/pg-core";
import { juniorConversations } from "./conversations";
import { timestamptz } from "./timestamps";

/**
 * Conversations whose searchable events may lack lexemes or vectors. An
 * event write adds the row in its own transaction, and the event search
 * heartbeat claims rows and queues one index run for each.
 * `conversation-events/search-pending.ts` owns the rows.
 */
export const juniorEventSearchPending = pgTable(
  "junior_event_search_pending",
  {
    conversationId: text("conversation_id").primaryKey(),
    // When the heartbeat queued a run. A write after that sets it to null.
    claimedAt: timestamptz("claimed_at"),
  },
  (table) => [
    foreignKey({
      name: "junior_event_search_pending_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [juniorConversations.conversationId],
    }).onDelete("cascade"),
  ],
);
