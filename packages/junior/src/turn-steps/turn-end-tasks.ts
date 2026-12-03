// Main's work after a Turn, for a core Turn: its session tasks, such as
// memory capture, its event search, and its Conversation metadata. Its own
// consumer group of the Turn-ended messages runs it, so its wait for the
// Turn's end event does not hold up the other steps after a Turn.
import type { AppContext } from "@/app/context-types";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import type { QueueConsumer } from "@/chat/queue/provider";
import { runTurnEndTasks } from "@/chat/task-execution/turn-end-tasks";
import type { EngineContext } from "@/core/engine-context";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { findTurn } from "@/core/turn/state";
import { compat__hasWrittenTurnEnd } from "@/delivery/compat__turn-ended";
import {
  retryWhileRepliesPending,
  TurnRepliesPendingError,
} from "@/delivery/turn-replies";
import type { HostEngineContext } from "./engine-context";
import { findTurnRequesterSource } from "./requester";
import { readTurnConversation } from "./turn-behavior";

/**
 * The queue consumer that runs the work after each core Turn, once main's end
 * event of the Turn exists, as main runs it after the end. `sendPluginTask`
 * queues the session tasks, as main's Slack Turn does. Without it, they run
 * here, as the local CLI's do.
 */
export function turnEndTasksConsumer(
  app: AppContext,
  engineCtx: HostEngineContext,
  sendPluginTask?: SendPluginTask,
): QueueConsumer {
  return retryWhileRepliesPending(
    readTurnEndedMessages(engineCtx, async ({ turnId }) => {
      await runCoreTurnEndTasks(app, engineCtx, turnId, sendPluginTask);
    }),
  );
}

async function runCoreTurnEndTasks(
  app: AppContext,
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
  send: SendPluginTask | undefined,
): Promise<void> {
  const turn = await findTurn(ctx, turnId);
  // A Turn that never ran gets no end event, and main runs nothing for it.
  if (!turn?.startedAt) {
    return;
  }
  // The end event follows the Turn's replies, and a run's answer, so this
  // tries again until another consumer writes it.
  if (!(await compat__hasWrittenTurnEnd(ctx, turn))) {
    throw new TurnRepliesPendingError(turn.turnId);
  }
  const source = await findTurnRequesterSource(ctx, turn);
  const { behavior } = await readTurnConversation(ctx, turn, { source });
  await runTurnEndTasks({
    app,
    behavior,
    completed: turn.state === "completed",
    conversationId: turn.conversationId,
    ...(send ? { send } : undefined),
    turnId: turn.turnId,
  });
}
