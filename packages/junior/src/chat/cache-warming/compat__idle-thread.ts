import type { StateAdapter } from "chat";
import type { AppContext } from "@/app/context-types";
import { withThreadEventLock } from "@/thread-events/lock";
import type { CompactionWrite } from "@/chat/services/context-compaction-plan";
import { writeCompactionPlan } from "@/chat/services/context-compaction-swap";
import { withIdleThread } from "@/chat/task-execution/store";
import { findOpenTurns } from "@/core/turn/state";

class CoreTurnOpenError extends Error {}

export async function compat__withIdleThread<T>(
  app: Pick<AppContext, "sql">,
  args: { conversationId: string; state: StateAdapter },
  work: (fence: () => Promise<void>, write: CompactionWrite) => Promise<T>,
): Promise<T | "busy"> {
  const write: CompactionWrite = (writeApp, threadId, plan) =>
    withThreadEventLock(app.sql, threadId, async () => {
      const open = await findOpenTurns({ executor: app.sql }, threadId);
      if (open.length > 0) throw new CoreTurnOpenError();
      return await writeCompactionPlan(writeApp, threadId, plan);
    });
  try {
    return await withIdleThread(args, (fence) => work(fence, write));
  } catch (error) {
    if (error instanceof CoreTurnOpenError) return "busy";
    throw error;
  }
}
