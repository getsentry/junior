import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { createToolState } from "@/chat/tool-support/create-tools";
import type { ToolState } from "@/chat/tool-support/types";
import { juniorTurnOperationResults } from "@/db/schema";

function storedOperationKey(operationKey: string): string {
  return createHash("sha256").update(operationKey).digest("hex");
}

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
    getOperationResult: <T>(operationKey: string): T | undefined =>
      state.getOperationResult<T>(storedOperationKey(operationKey)) ??
      state.getOperationResult<T>(operationKey),
    setOperationResult: async (operationKey: string, result: unknown) => {
      const key = storedOperationKey(operationKey);
      await state.setOperationResult(key, result);
      await app.sql
        .db()
        .insert(juniorTurnOperationResults)
        .values({ turnId, operationKey: key, result })
        .onConflictDoNothing();
    },
  };
}
