import { sql } from "drizzle-orm";
import { check, foreignKey, integer, pgTable, text } from "drizzle-orm/pg-core";
import { juniorThreads } from "./threads";
import { timestamptz } from "./timestamps";
import { embeddingVector } from "@/db/embeddings";

export const juniorThreadEmbeddings = pgTable(
  "junior_conversation_embeddings",
  {
    conversationId: text("conversation_id").primaryKey(),
    throughSeq: integer("through_seq"),
    provider: text("provider").notNull(),
    model: text("model").notNull(),
    dimensions: integer("dimensions").notNull(),
    embedding: embeddingVector("embedding").notNull(),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
  },
  (table) => [
    foreignKey({
      name: "junior_conversation_embeddings_conversation_fk",
      columns: [table.conversationId],
      foreignColumns: [juniorThreads.conversationId],
    }).onDelete("cascade"),
    check(
      "junior_conversation_embeddings_dimensions_check",
      sql`vector_dims(${table.embedding}) = ${table.dimensions}`,
    ),
  ],
);
