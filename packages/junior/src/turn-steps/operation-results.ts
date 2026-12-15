// The operation results of a core Turn's side-effect tool calls, so a call
// that a later step repeats returns the first result, as main's tool state
// does for its whole run (`createToolState` in
// chat/tool-support/create-tools.ts). Core builds tools for each step.
import { createHash } from "node:crypto";
import { eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { createToolState } from "@/chat/tool-support/create-tools";
import type { ToolState } from "@/chat/tool-support/types";
import { juniorTurnOperationResults } from "@/db/schema";

// An operation key holds the tool's whole input, such as a canvas body, and
// a Postgres btree row holds at most 2,704 bytes. The row keeps a hash.
function storedOperationKey(operationKey: string): string {
  return createHash("sha256").update(operationKey).digest("hex");
}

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
    // A row that a Turn stored before keys were hashed holds the raw key.
    // Delete the raw lookup when no such Turn can still run.
    getOperationResult: <T>(operationKey: string): T | undefined =>
      state.getOperationResult<T>(storedOperationKey(operationKey)) ??
      state.getOperationResult<T>(operationKey),
    // The in-memory set runs before its first await, so the result is
    // readable before the insert.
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
