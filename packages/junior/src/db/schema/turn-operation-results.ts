import { jsonb, pgTable, primaryKey, text, uuid } from "drizzle-orm/pg-core";
import { timestamptz } from "./timestamps";
import { juniorTurns } from "./turns";

/**
 * The result of each side-effect tool call of a core Turn, by a hash of its
 * operation key, so a repeat in a later step of the Turn returns it instead
 * of acting again. The host's tool state
 * (`src/turn-steps/operation-results.ts`) owns the rows. A result holds what
 * the tool returns on a repeat, such as ids and permalinks.
 */
export const juniorTurnOperationResults = pgTable(
  "junior_turn_operation_results",
  {
    turnId: uuid("turn_id")
      .notNull()
      .references(() => juniorTurns.id, { onDelete: "cascade" }),
    operationKey: text("operation_key").notNull(),
    result: jsonb("result").notNull(),
    createdAt: timestamptz("created_at").defaultNow().notNull(),
  },
  (table) => [primaryKey({ columns: [table.turnId, table.operationKey] })],
);
