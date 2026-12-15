import type { AppContext } from "@/app/context-types";
import { THREAD_METADATA_TASK } from "@/threads/metadata/task";
import type { TurnBehavior } from "@/threads/kind-behavior";
import { logException } from "@/chat/logging";
import type { PluginTaskQueueMessage } from "@/chat/plugins/task-queue";
import {
  processPluginTask,
  scheduleSessionCompletedPluginTasks,
  type SendPluginTask,
} from "@/chat/plugins/task-runner";

async function runTask(
  app: AppContext,
  message: PluginTaskQueueMessage,
  threadId: string,
  turnId: string,
): Promise<void> {
  try {
    await processPluginTask(message, { app });
  } catch (error) {
    logException(error, "conversation.plugin.session_completion_task.failed", {
      conversationId: threadId,
      pluginName: message.plugin,
      taskName: message.name,
      turnId,
    });
  }
}

export async function runTurnEndTasks(args: {
  app: AppContext;
  behavior: Pick<TurnBehavior, "conversationMetadata" | "sessionTasks">;
  completed: boolean;
  conversationId: string;
  send?: SendPluginTask;
  turnId: string;
}): Promise<void> {
  const { behavior, conversationId, turnId } = args;
  const params = { conversationId, sessionId: turnId };
  const send =
    args.send ??
    (async (message: PluginTaskQueueMessage) => {
      await runTask(args.app, message, conversationId, turnId);
    });
  if (args.completed && behavior.sessionTasks) {
    try {
      await scheduleSessionCompletedPluginTasks(args.app, params, send);
    } catch (error) {
      logException(
        error,
        "conversation.plugin.session_completion_task.failed",
        {
          conversationId,
          turnId,
        },
      );
    }
    return;
  }
  if (args.completed && behavior.conversationMetadata) {
    await send({ ...THREAD_METADATA_TASK, params });
  }
}
