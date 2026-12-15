import { sql } from "drizzle-orm";
import {
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { juniorThreadEvents } from "./thread-events";
import { timestamptz } from "./timestamps";
import { tsvector } from "./tsvector";

export const juniorThreadEventLexemes = pgTable(
  "junior_conversation_event_lexemes",
  {
    conversationId: text("conversation_id").notNull(),
    seq: integer("seq").notNull(),
    lexemes: tsvector("lexemes").notNull(),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_conversation_event_lexemes_pk",
      columns: [table.conversationId, table.seq],
    }),
    foreignKey({
      name: "junior_conversation_event_lexemes_event_fk",
      columns: [table.conversationId, table.seq],
      foreignColumns: [
        juniorThreadEvents.conversationId,
        juniorThreadEvents.seq,
      ],
    }).onDelete("cascade"),
    index("junior_conversation_event_lexemes_lexemes_idx").using(
      "gin",
      table.lexemes,
    ),
    index("junior_conversation_event_lexemes_text_idx")
      .on(table.conversationId, table.seq)
      .where(sql`length(${table.lexemes}) > 0`),
  ],
);
