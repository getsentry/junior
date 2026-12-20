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
  "junior_thread_event_lexemes",
  {
    threadId: text("thread_id").notNull(),
    seq: integer("seq").notNull(),
    lexemes: tsvector("lexemes").notNull(),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_thread_event_lexemes_pk",
      columns: [table.threadId, table.seq],
    }),
    foreignKey({
      name: "junior_thread_event_lexemes_event_fk",
      columns: [table.threadId, table.seq],
      foreignColumns: [juniorThreadEvents.threadId, juniorThreadEvents.seq],
    }).onDelete("cascade"),
    index("junior_thread_event_lexemes_lexemes_idx")
      .using("gin", table.lexemes)
      .with({ fastupdate: false }),
    index("junior_thread_event_lexemes_text_idx")
      .on(table.threadId, table.seq)
      .where(sql`length(${table.lexemes}) > 0`),
  ],
);
