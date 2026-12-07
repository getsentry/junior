// Main's work after a Turn, for a core Turn: its Conversation title, its
// session tasks, such as memory capture, and its Conversation metadata. Its
// own consumer group of the Turn-ended messages runs it, so its wait for the
// Turn's end event does not hold up the other steps after a Turn.
import type { AppContext } from "@/app/context-types";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import type { QueueConsumer } from "@/core/queue-provider";
import { hydrateConversationMessages } from "@/chat/conversations/messages";
import {
  scheduleConversationTitle,
  settleConversationTitleWork,
} from "@/chat/services/conversation-title";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import { runTurnEndTasks } from "@/chat/task-execution/turn-end-tasks";
import type { EngineContext } from "@/core/engine-context";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { withLogContext } from "@/chat/logging";
import { compat__hasWrittenTurnEnd } from "@/delivery/compat__turn-ended";
import { findReplyFailure } from "@/delivery/reply-failed";
import {
  retryWhileRepliesPending,
  TurnRepliesPendingError,
} from "@/delivery/turn-replies";
import type { HostEngineContext } from "./engine-context";
import { findTurnRequester, findTurnRequesterSource } from "./requester";
import { findRootConversationId, requesterLogContext } from "./step-telemetry";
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
  // Main runs this work in its run's log context. Telemetry must not stop
  // the work.
  const [found, rootConversationId] = await Promise.all([
    findTurnRequester({ app, executor: ctx.executor }, turn).catch(
      () => undefined,
    ),
    findRootConversationId(ctx.executor, turn.conversationId).catch(
      () => undefined,
    ),
  ]);
  await withLogContext(
    {
      conversationId: turn.conversationId,
      rootConversationId,
      turnEngine: "core",
      ...requesterLogContext(found),
    },
    () => runEndedTurnTasks(app, ctx, turn, send),
  );
}

async function runEndedTurnTasks(
  app: AppContext,
  ctx: Pick<EngineContext, "executor">,
  turn: TurnRecord,
  send: SendPluginTask | undefined,
): Promise<void> {
  // Main starts the title once a Turn's messages are stored, before its
  // session tasks run, so a reply notice can show it.
  await writeConversationTitle(app, turn.conversationId);
  const source = await findTurnRequesterSource(ctx, turn);
  const { behavior } = await readTurnConversation(ctx, turn, { source });
  await runTurnEndTasks({
    app,
    behavior,
    // As main, a Turn whose reply Slack refused did not complete.
    completed:
      turn.state === "completed" && !(await findReplyFailure(ctx, turn)),
    conversationId: turn.conversationId,
    ...(send ? { send } : undefined),
    turnId: turn.turnId,
  });
}

/**
 * Starts the Conversation's title from its stored Messages, as main does
 * once it stores them, and waits for it. Main writes a title only once.
 */
export async function writeConversationTitle(
  app: Parameters<typeof scheduleConversationTitle>[0],
  conversationId: string,
): Promise<void> {
  const conversation = coerceThreadConversationState(undefined);
  await hydrateConversationMessages(app, { conversation, conversationId });
  scheduleConversationTitle(app, { conversation, conversationId });
  await settleConversationTitleWork(app, conversationId);
}
