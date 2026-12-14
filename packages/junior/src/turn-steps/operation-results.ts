import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { createToolState } from "@/chat/tool-support/create-tools";
import type { ToolState } from "@/chat/tool-support/types";
import { juniorTurnOperationResults } from "@/db/schema";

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
