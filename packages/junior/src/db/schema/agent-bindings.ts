import { pgTable, primaryKey, text, uniqueIndex } from "drizzle-orm/pg-core";
import { juniorThreads } from "./threads";

export const juniorAgentBindings = pgTable(
  "junior_agent_bindings",
  {
    parentThreadId: text("parent_conversation_id")
      .notNull()
      .references(() => juniorThreads.threadId),
    name: text("name").notNull(),
    childThreadId: text("child_conversation_id")
      .notNull()
      .references(() => juniorThreads.threadId),
  },
  (table) => [
    primaryKey({
      columns: [table.parentThreadId, table.name],
    }),
    uniqueIndex("junior_agent_bindings_child_idx").on(table.childThreadId),
  ],
);
