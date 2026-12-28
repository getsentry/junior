import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import { logException } from "@/chat/logging";
import {
  processPluginTask,
  scheduleTurnStartedPluginTasks,
} from "@/turn-steps/plugin-task-runner";
import type { SendPluginTask } from "@/chat/plugins/task-queue";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { readsFirstTurnInputs } from "@/turn-records/requester";

export async function runTurnStartedTasks(
  app: EngineAppContext,
  ctx: Pick<EngineContext, "executor">,
  turn: Pick<ClaimedTurn, "threadId" | "turnId">,
  inputs: readonly unknown[],
  send: SendPluginTask | undefined,
): Promise<void> {
  if (!(await readsFirstTurnInputs(ctx, turn, inputs))) return;
  try {
    await scheduleTurnStartedPluginTasks(
      app,
      { threadId: turn.threadId, sessionId: turn.turnId },
      send ??
        (async (message) => {
          await processPluginTask(message, { app });
        }),
    );
  } catch (error) {
    logException(error, "conversation.plugin.turn_started_task.failed", {
      threadId: turn.threadId,
      turnId: turn.turnId,
    });
  }
}
