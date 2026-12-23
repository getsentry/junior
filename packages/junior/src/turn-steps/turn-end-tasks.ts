import type { AppContext } from "@/app/context-types";
import type { PluginTaskQueueMessage } from "@/chat/plugins/task-queue";
import {
  processPluginTask,
  scheduleSessionCompletedPluginTasks,
  scheduleTurnEndedPluginTasks,
} from "@/turn-steps/plugin-task-runner";
import type { SendPluginTask } from "@/chat/plugins/task-queue";
import { THREAD_METADATA_TASK } from "@/turn-steps/thread-metadata-task";
import type { TurnBehavior } from "@/threads/kind-behavior";
import type { QueueConsumer } from "@/queue/contract";
import { slackMentionedUserIds } from "@/chat/identities/slack-mention";
import { hydrateThreadMessages } from "@/threads/messages";
import { loadThreadSlackTenantIds } from "@/threads/sql/event-actor";
import {
  scheduleThreadTitle,
  settleThreadTitleWork,
} from "@/chat/services/thread-title";
import { coerceThreadState } from "@/chat/state/thread";
import type { EngineContext } from "@/core/engine-context";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { logException, withLogContext } from "@/chat/logging";
import { hasTurnEnded, hasTurnStarted } from "@/threads/turn-lifecycle";
import { findReplyFailure } from "@/delivery/reply-failed";
import {
  retryWhileRepliesPending,
  TurnRepliesPendingError,
} from "@/delivery/turn-replies";
import type { HostEngineContext } from "./engine-context";
import { findTurnRequester, findTurnRequesterSource } from "./requester";
import { findRootThreadId, requesterLogContext } from "./turn-log-context";
import { readTurnThread } from "./turn-behavior";
import { readTurnSettledMessages } from "./turn-settled";

type SaveSlackUserNames = (
  app: AppContext,
  teamId: string,
  userIds: readonly string[],
) => Promise<void>;

type TurnEndDeps = {
  saveSlackUserNames: SaveSlackUserNames;
  sendPluginTask?: SendPluginTask;
};

export function turnEndTasksConsumer(
  app: AppContext,
  engineCtx: HostEngineContext,
  deps: TurnEndDeps,
): QueueConsumer {
  return retryWhileRepliesPending(
    readTurnSettledMessages(engineCtx, async ({ turnId }) => {
      await runCoreTurnEndTasks(app, engineCtx, turnId, deps);
    }),
  );
}

async function runCoreTurnEndTasks(
  app: AppContext,
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
  deps: TurnEndDeps,
): Promise<void> {
  const turn = await findTurn(ctx, turnId);
  if (!turn || !(await hasTurnStarted(ctx, turn))) {
    return;
  }
  if (!(await hasTurnEnded(ctx, turn))) {
    throw new TurnRepliesPendingError(turn.turnId);
  }
  const [found, rootThreadId] = await Promise.all([
    findTurnRequester({ app, executor: ctx.executor }, turn).catch(
      () => undefined,
    ),
    findRootThreadId(ctx.executor, turn.threadId).catch(() => undefined),
  ]);
  await withLogContext(
    {
      threadId: turn.threadId,
      rootThreadId,
      ...requesterLogContext(found),
    },
    () => runEndedTurnTasks(app, ctx, turn, deps),
  );
}

async function runEndedTurnTasks(
  app: AppContext,
  ctx: Pick<EngineContext, "executor">,
  turn: TurnRecord,
  deps: TurnEndDeps,
): Promise<void> {
  const thread = coerceThreadState(undefined);
  await hydrateThreadMessages(app, {
    conversation: thread,
    threadId: turn.threadId,
  });
  await saveMentionedNames(app, turn.threadId, thread, deps);
  scheduleThreadTitle(app, { conversation: thread, threadId: turn.threadId });
  await settleThreadTitleWork(app, turn.threadId);
  const source = await findTurnRequesterSource(ctx, turn);
  const { behavior } = await readTurnThread(ctx, turn, { source });
  await runTurnEndTasks({
    app,
    behavior,
    completed:
      turn.state === "completed" && !(await findReplyFailure(ctx, turn)),
    threadId: turn.threadId,
    ...(deps.sendPluginTask ? { send: deps.sendPluginTask } : undefined),
    turnId: turn.turnId,
  });
}

async function saveMentionedNames(
  app: AppContext,
  threadId: string,
  thread: ReturnType<typeof coerceThreadState>,
  { saveSlackUserNames }: TurnEndDeps,
): Promise<void> {
  const userIds = thread.messages.flatMap((message) =>
    slackMentionedUserIds(message.text),
  );
  if (userIds.length === 0) return;
  const teamId = (await loadThreadSlackTenantIds(app.sql, [threadId])).get(
    threadId,
  );
  if (teamId) await saveSlackUserNames(app, teamId, userIds);
}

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
      threadId,
      pluginName: message.plugin,
      taskName: message.name,
      turnId,
    });
  }
}

async function runTurnEndTasks(args: {
  app: AppContext;
  behavior: Pick<TurnBehavior, "threadMetadata" | "sessionTasks">;
  completed: boolean;
  threadId: string;
  send?: SendPluginTask;
  turnId: string;
}): Promise<void> {
  const { behavior, threadId, turnId } = args;
  const params = { threadId, sessionId: turnId };
  const send =
    args.send ??
    (async (message: PluginTaskQueueMessage) => {
      await runTask(args.app, message, threadId, turnId);
    });
  if (behavior.sessionTasks) {
    try {
      await scheduleTurnEndedPluginTasks(args.app, params, send);
    } catch (error) {
      logException(error, "conversation.plugin.turn_ended_task.failed", {
        threadId,
        turnId,
      });
    }
  }
  if (args.completed && behavior.sessionTasks) {
    try {
      await scheduleSessionCompletedPluginTasks(args.app, params, send);
    } catch (error) {
      logException(
        error,
        "conversation.plugin.session_completion_task.failed",
        {
          threadId,
          turnId,
        },
      );
    }
    return;
  }
  if (args.completed && behavior.threadMetadata) {
    await send({ ...THREAD_METADATA_TASK, params });
  }
}
