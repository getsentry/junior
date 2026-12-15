import type { AppContext } from "@/app/context-types";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import type { QueueConsumer } from "@/queue/contract";
import { hydrateThreadMessages } from "@/threads/messages";
import {
  scheduleThreadTitle,
  settleThreadTitleWork,
} from "@/chat/services/thread-title";
import { coerceThreadState } from "@/chat/state/thread";
import { runTurnEndTasks } from "@/chat/task-execution/turn-end-tasks";
import type { EngineContext } from "@/core/engine-context";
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
import { findRootThreadId, requesterLogContext } from "./step-telemetry";
import { readTurnThread } from "./turn-behavior";
import { readTurnSettledMessages } from "./turn-settled";

export function turnEndTasksConsumer(
  app: AppContext,
  engineCtx: HostEngineContext,
  sendPluginTask?: SendPluginTask,
): QueueConsumer {
  return retryWhileRepliesPending(
    readTurnSettledMessages(engineCtx, async ({ turnId }) => {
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
  if (!turn?.startedAt) {
    return;
  }
  if (!(await compat__hasWrittenTurnEnd(ctx, turn))) {
    throw new TurnRepliesPendingError(turn.turnId);
  }
  const [found, rootConversationId] = await Promise.all([
    findTurnRequester({ app, executor: ctx.executor }, turn).catch(
      () => undefined,
    ),
    findRootThreadId(ctx.executor, turn.conversationId).catch(() => undefined),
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
  await writeThreadTitle(app, turn.conversationId);
  const source = await findTurnRequesterSource(ctx, turn);
  const { behavior } = await readTurnThread(ctx, turn, { source });
  await runTurnEndTasks({
    app,
    behavior,
    completed:
      turn.state === "completed" && !(await findReplyFailure(ctx, turn)),
    conversationId: turn.conversationId,
    ...(send ? { send } : undefined),
    turnId: turn.turnId,
  });
}

export async function writeThreadTitle(
  app: Parameters<typeof scheduleThreadTitle>[0],
  threadId: string,
): Promise<void> {
  const thread = coerceThreadState(undefined);
  await hydrateThreadMessages(app, {
    conversation: thread,
    conversationId: threadId,
  });
  scheduleThreadTitle(app, { conversation: thread, conversationId: threadId });
  await settleThreadTitleWork(app, threadId);
}
