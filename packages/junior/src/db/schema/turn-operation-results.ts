import { pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { legacyThreadKeysJsonb } from "./legacy-thread-keys-jsonb";
import { timestamptz } from "./timestamps";
import { juniorTurns } from "./turns";

export const juniorTurnOperationResults = pgTable(
  "junior_turn_operation_results",
  {
    turnId: uuid("turn_id")
      .notNull()
      .references(() => juniorTurns.id, { onDelete: "cascade" }),
    operationKey: text("operation_key").notNull(),
    result: legacyThreadKeysJsonb("result").notNull(),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.turnId, table.operationKey] })],
);
