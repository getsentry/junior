// The operation results of a core Turn's side-effect tool calls, so a call
// that a later step repeats returns the first result, as main's tool state
// does for its whole run (`createToolState` in
// chat/tool-support/create-tools.ts). Core builds tools for each step.
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { createToolState } from "@/chat/tool-support/create-tools";
import type { ToolState } from "@/chat/tool-support/types";
import { juniorTurnOperationResults } from "@/db/schema";

/**
 * Loads the operation results that earlier steps of the Turn stored, as the
 * step's tool state. A new result is readable at once, then stored.
 */
export async function loadTurnToolState(
  app: Pick<AppContext, "sql">,
  turnId: string,
): Promise<ToolState> {
  const rows = await app.sql
    .db()
    .select({
      operationKey: juniorTurnOperationResults.operationKey,
      result: juniorTurnOperationResults.result,
    })
    .from(juniorTurnOperationResults)
    .where(eq(juniorTurnOperationResults.turnId, turnId));
  const state = createToolState();
  for (const row of rows) {
    // oxlint-disable-next-line no-await-in-loop -- An in-memory set.
    await state.setOperationResult(row.operationKey, row.result);
  }
  return {
    getOperationResult: state.getOperationResult,
    // The in-memory set runs before its first await, so the result is
    // readable before the insert.
    setOperationResult: async (operationKey: string, result: unknown) => {
      await state.setOperationResult(operationKey, result);
      await app.sql
        .db()
        .insert(juniorTurnOperationResults)
        .values({ turnId, operationKey, result })
        .onConflictDoNothing();
    },
  };
}
