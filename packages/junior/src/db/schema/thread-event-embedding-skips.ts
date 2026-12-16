import {
  foreignKey,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { juniorThreadEvents } from "./thread-events";
import { timestamptz } from "./timestamps";

export const juniorThreadEventEmbeddingSkips = pgTable(
  "junior_thread_event_embedding_skips",
  {
    threadId: text("thread_id").notNull(),
    seq: integer("seq").notNull(),
    reason: text("reason").notNull(),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_thread_event_embedding_skips_pk",
      columns: [table.threadId, table.seq],
    }),
    foreignKey({
      name: "junior_thread_event_embedding_skips_event_fk",
      columns: [table.threadId, table.seq],
      foreignColumns: [juniorThreadEvents.threadId, juniorThreadEvents.seq],
    }).onDelete("cascade"),
  ],
);
