import { inArray } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurnInbox } from "@/db/schema/turn-inbox";
import { juniorTurns } from "@/db/schema/turns";

export async function purgeTurns(
  { executor }: Pick<EngineContext, "executor">,
  threadIds: readonly string[],
): Promise<void> {
  const ids = [...threadIds];
  await executor
    .db()
    .delete(juniorTurnInbox)
    .where(inArray(juniorTurnInbox.conversationId, ids));
  await executor
    .db()
    .delete(juniorTurns)
    .where(inArray(juniorTurns.conversationId, ids));
}
