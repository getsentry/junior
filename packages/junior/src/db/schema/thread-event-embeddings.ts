import { sql } from "drizzle-orm";
import {
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  primaryKey,
  text,
} from "drizzle-orm/pg-core";
import { juniorThreadEvents } from "./thread-events";
import { timestamptz } from "./timestamps";
import { embeddingHalfvec } from "@/db/embeddings";

export const juniorThreadEventEmbeddings = pgTable(
  "junior_conversation_event_embeddings",
  {
    conversationId: text("conversation_id").notNull(),
    seq: integer("seq").notNull(),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    dimensions: integer("dimensions").notNull(),
    embedding: embeddingHalfvec("embedding").notNull(),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
  },
  (table) => [
    primaryKey({
      name: "junior_conversation_event_embeddings_pk",
      columns: [table.conversationId, table.seq],
    }),
    foreignKey({
      name: "junior_conversation_event_embeddings_event_fk",
      columns: [table.conversationId, table.seq],
      foreignColumns: [
        juniorThreadEvents.conversationId,
        juniorThreadEvents.seq,
      ],
    }).onDelete("cascade"),
    check(
      "junior_conversation_event_embeddings_dimensions_check",
      sql`vector_dims(${table.embedding}) = ${table.dimensions}`,
    ),
    index("junior_conversation_event_embeddings_model_idx").on(
      table.conversationId,
      table.provider,
      table.model,
      table.seq,
    ),
  ],
);
