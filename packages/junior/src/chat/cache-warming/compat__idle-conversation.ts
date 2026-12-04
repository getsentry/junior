import type { StateAdapter } from "chat";
import type { AppContext } from "@/app/context-types";
import { withConversationEventLock } from "@/conversation-events/lock";
import type { CompactionWrite } from "@/chat/services/context-compaction-plan";
import { writeCompactionPlan } from "@/chat/services/context-compaction-swap";
import { withIdleConversation } from "@/chat/task-execution/store";
import { findOpenTurns } from "@/core/turn/state";

class CoreTurnOpenError extends Error {}

/**
 * Main's `withIdleConversation`, which sees only main's Runs, that is also
 * busy while the Conversation has an open core Turn: queued, running, or
 * waiting, as main is busy while a Run is paused. `work` writes with `write`,
 * which checks under the Conversation lock that core places Turns under.
 */
export async function compat__withIdleConversation<T>(
  app: Pick<AppContext, "sql">,
  args: { conversationId: string; state: StateAdapter },
  work: (fence: () => Promise<void>, write: CompactionWrite) => Promise<T>,
): Promise<T | "busy"> {
  const write: CompactionWrite = (writeApp, conversationId, plan) =>
    // Core creates Turns under this lock (`placeInputs`), and
    // `replaceHistory` takes it again, so no Turn opens before the write.
    withConversationEventLock(app.sql, conversationId, async () => {
      const open = await findOpenTurns({ executor: app.sql }, conversationId);
      if (open.length > 0) throw new CoreTurnOpenError();
      return await writeCompactionPlan(writeApp, conversationId, plan);
    });
  try {
    return await withIdleConversation(args, (fence) => work(fence, write));
  } catch (error) {
    if (error instanceof CoreTurnOpenError) return "busy";
    throw error;
  }
}
