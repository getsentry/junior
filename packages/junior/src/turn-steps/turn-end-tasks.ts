import type { EngineAppContext } from "@/chat/core-hooks/engine-app-context";
import type {
  PluginTaskQueueMessage,
  SendPluginTask,
} from "@/chat/plugins/task-queue";
import {
  processPluginTask,
  scheduleSessionCompletedPluginTasks,
  scheduleTurnEndedPluginTasks,
} from "@/turn-steps/plugin-task-runner";
import { THREAD_METADATA_TASK } from "@/turn-steps/thread-metadata-task";
import type { TurnBehavior } from "@/threads/kind-behavior";
import type { QueueConsumer } from "@/queue/contract";
import { slackMentionedUserIds } from "@/chat/slack-format/mention";
import { hydrateThreadMessages } from "@/threads/messages";
import { loadThreadSlackTenantIds } from "@/threads/sql/event-actor";
import {
  scheduleThreadTitle,
  settleThreadTitleWork,
} from "@/turn-steps/thread-title";
import { coerceThreadState } from "@/threads/thread-state";
import type { EngineContext } from "@/core/engine-context";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { logException, withLogContext } from "@/chat/logging";
import { hasTurnEnded, hasTurnStarted } from "@/threads/turn-lifecycle";
import { findReplyFailure } from "@/delivery/reply-failed";
import {
  retryWhileRepliesPending,
  TurnRepliesPendingError,
} from "@/delivery/turn-replies";
import type { HostEngineContext } from "@/turn-records/scheduling";
import {
  findTurnRequester,
  findTurnRequesterSource,
} from "@/turn-records/requester";
import {
  findRootThreadId,
  requesterLogContext,
} from "@/turn-records/turn-log-context";
import { readTurnThread } from "@/turn-records/turn-behavior";
import { readTurnSettledMessages } from "./turn-settled";

type SaveSlackUserNames = (
  teamId: string,
  userIds: readonly string[],
) => Promise<void>;

type TurnEndDeps = {
  saveSlackUserNames: SaveSlackUserNames;
  sendPluginTask?: SendPluginTask;
};

export function turnEndTasksConsumer(
  app: EngineAppContext,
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
  app: EngineAppContext,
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
  app: EngineAppContext,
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
  app: EngineAppContext,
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
  if (teamId) await saveSlackUserNames(teamId, userIds);
}

async function runTask(
  app: EngineAppContext,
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
  app: EngineAppContext;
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
  if (args.completed) {
    try {
      await scheduleSessionCompletedPluginTasks(args.app, params, send, {
        everyTurnOnly: !behavior.sessionTasks,
      });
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
  }
  if (args.completed && !behavior.sessionTasks && behavior.threadMetadata) {
    await send({ ...THREAD_METADATA_TASK, params });
  }
}
