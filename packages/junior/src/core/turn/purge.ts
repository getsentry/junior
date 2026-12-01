// Deletes the Turn engine's rows of purged Conversations. Purge is the
// host's, but only core writes its own tables.
import { inArray } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurnInbox } from "@/db/schema/turn-inbox";
import { juniorTurns } from "@/db/schema/turns";

/**
 * Deletes the Turns and inputs of these Conversations. Inputs hold message
 * text. Call it after their events are deleted: that removes their outbox
 * rows, which refer to the Turns.
 */
export async function purgeTurns(
  { executor }: Pick<EngineContext, "executor">,
  conversationIds: readonly string[],
): Promise<void> {
  const ids = [...conversationIds];
  // Inputs refer to their Turns, so they go first.
  await executor
    .db()
    .delete(juniorTurnInbox)
    .where(inArray(juniorTurnInbox.conversationId, ids));
  await executor
    .db()
    .delete(juniorTurns)
    .where(inArray(juniorTurns.conversationId, ids));
}
