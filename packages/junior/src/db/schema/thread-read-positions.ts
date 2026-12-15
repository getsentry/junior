import { integer, pgTable, primaryKey, text } from "drizzle-orm/pg-core";
import { juniorThreads } from "./threads";
import { juniorUsers } from "./users";
import { timestamptz } from "./timestamps";

export const juniorThreadReadPositions = pgTable(
  "junior_conversation_read_positions",
  {
    userId: text("user_id")
      .notNull()
      .references(() => juniorUsers.id),
    conversationId: text("conversation_id")
      .notNull()
      .references(() => juniorThreads.conversationId),
    lastReadSeq: integer("last_read_seq").notNull(),
    updatedAt: timestamptz("updated_at").notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_conversation_read_positions_user_conversation_pk",
      columns: [table.userId, table.conversationId],
    }),
  ],
);
