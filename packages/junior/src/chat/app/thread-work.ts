import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import type { ThreadStore } from "@/threads/store";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type {
  ThreadWorkerContext,
  ThreadWorkerResult,
} from "@/chat/task-execution/worker";
import type { VercelThreadWorkCallbackOptions } from "@/chat/task-execution/vercel-callback";
import { createSlackConversationWorker } from "@/chat/task-execution/slack-work";
import { runNextPausedTurn } from "@/chat/task-execution/paused-turn";
import { createPausedTurns } from "@/chat/task-execution/turn-wake";
import {
  buildDispatchRoutingContext,
  createAgentDispatchThreadWorker,
  failStoppedDispatch,
} from "@/chat/agent-dispatch/work";
import { stopChildAgentsOf } from "@/chat/child-agents/stop";
import { logException, withLogContext } from "@/chat/logging";
import { resumeForPersonInput } from "@/threads/session-stop";
import { isTopLevel } from "@/threads/kind-behavior";
import { createThreadTurnWorker } from "@/chat/task-execution/thread-turn";
import { runThread } from "@/chat/task-execution/run-thread";
import {
  getDispatchThreadId,
  getDispatchInputMessageId,
} from "@/chat/agent-dispatch/store";
import { createSlackRuntime } from "./factory";
import type { JuniorRuntimeServiceOverrides } from "./services";
import { createSlackSystemTurnDelivery } from "@/chat/providers/slack/system-turn";
import type { SendPluginTask } from "@/chat/plugins/task-runner";

type SlackRuntime = ReturnType<typeof createSlackRuntime>;

interface ThreadWorkOptions {
  agentRunner: AgentRunner;
  app: AppContext;
  conversationStore: ThreadStore;
  getSlackAdapter: () => SlackAdapter;
  queue: ThreadWorkQueue;
  sendPluginTask: SendPluginTask;
  services?: JuniorRuntimeServiceOverrides | undefined;
  /** Keeps background work started by turns, such as titles, alive. */
  waitUntil?: (task: Promise<unknown>) => void;
  /**
   * Optional wrapper around the composed Slack runtime.
   * Eval harnesses use this so worker Delivery lands on TestThreads.
   */
  wrapRuntime?: (runtime: SlackRuntime) => SlackRuntime;
}

export type ThreadWorkCallbackOptions = VercelThreadWorkCallbackOptions;

/**
 * Build conversation work once for production and integration tests.
 * The app chooses the queue, state, Slack, and agent values here.
 */
export function createThreadWork(
  options: ThreadWorkOptions,
): ThreadWorkCallbackOptions & {
  runtime: SlackRuntime;
} {
  const pausedTurns = createPausedTurns(options.app, {
    conversationStore: options.conversationStore,
    queue: options.queue,
  });
  const baseRuntime = createSlackRuntime({
    app: options.app,
    getSlackAdapter: options.getSlackAdapter,
    pausedTurns,
    sendPluginTask: options.sendPluginTask,
    services: {
      ...options.services,
      agentRunner: options.agentRunner,
    },
    waitUntil: options.waitUntil,
  });
  const runtime = options.wrapRuntime?.(baseRuntime) ?? baseRuntime;
  const slackWorker = createSlackConversationWorker(options.app, {
    getSlackAdapter: options.getSlackAdapter,
    runNextPausedTurn: async (conversationId, runOptions) =>
      await runNextPausedTurn(
        conversationId,
        {
          agentRunner: options.agentRunner,
          app: options.app,
          pausedTurns,
          sendPluginTask: options.sendPluginTask,
        },
        runOptions,
      ),
    runtime,
    state: options.app.state,
  });
  const dispatchWorker = createAgentDispatchThreadWorker(options.app, {
    resumeTurn: async (dispatch, hooks) => {
      await runNextPausedTurn(
        getDispatchThreadId(dispatch),
        {
          agentRunner: options.agentRunner,
          app: options.app,
          inputMessageIds: [getDispatchInputMessageId(dispatch.id)],
          routingContext: buildDispatchRoutingContext(dispatch),
          pausedTurns,
          sendPluginTask: options.sendPluginTask,
        },
        { checkIn: hooks.checkIn, shouldYield: hooks.shouldYield },
      );
    },
    runTurn: runtime.runDispatchTurn,
  });
  const conversationTurnWorker = createThreadTurnWorker(
    options.app,
    options.agentRunner,
    createSlackSystemTurnDelivery(options.app, {
      getSlackAdapter: options.getSlackAdapter,
      state: options.app.state,
    }),
    { queue: options.queue, state: options.app.state },
  );
  const runWithStopCascade = async (
    context: ThreadWorkerContext,
  ): Promise<ThreadWorkerResult> => {
    // A run can see its stop late. Then it stops the child agents that it
    // spawned or gave new work to after the stop.
    const readStopSignal = context.stopSignal;
    let stopSignal: AbortSignal | undefined;
    const stopLateChildAgents = async () => {
      if (stopSignal?.aborted) {
        await stopChildAgentsOf(
          options.app,
          context.conversationId,
          options.app.state,
        );
      }
    };
    let result: ThreadWorkerResult;
    try {
      result = await runThread(
        options.app,
        {
          ...context,
          stopSignal: readStopSignal
            ? () => (stopSignal = readStopSignal())
            : undefined,
        },
        {
          destinations: { slack: slackWorker },
          runDispatch: dispatchWorker,
          runTurn: conversationTurnWorker,
          state: options.app.state,
        },
      );
    } catch (error) {
      // After a seen stop, the run throws only when saving the cancelled Turn
      // fails. With retries left, `recordThreadRetry` keeps the `runId`,
      // so the retried run sees the stop and cascades. On the final attempt,
      // only this cascade stops the late child agents. The run's own error
      // wins over a failed cascade.
      await stopLateChildAgents().catch((cascadeError: unknown) => {
        logException(cascadeError, "conversation.stop.cascade.failed");
      });
      throw error;
    }
    await stopLateChildAgents();
    return result;
  };
  const run = async (
    context: ThreadWorkerContext,
  ): Promise<ThreadWorkerResult> => {
    // New work ends a stop or a limit hold, on a root or a child.
    await resumeForPersonInput(
      options.app,
      context.conversationId,
      context.attempt.messages,
    );
    const conversation = await options.conversationStore.get({
      conversationId: context.conversationId,
    });
    const topLevel = !conversation || isTopLevel(conversation);
    // Bind the tree root once, so spans of child agents count by root.
    return await withLogContext(
      {
        rootConversationId:
          conversation?.rootConversationId ??
          (topLevel ? context.conversationId : undefined),
      },
      () => runWithStopCascade(context),
    );
  };
  return {
    beforeWorkStops: (conversationId) =>
      failStoppedDispatch(options.app, conversationId),
    conversationStore: options.conversationStore,
    getSlackAdapter: options.getSlackAdapter,
    queue: options.queue,
    run,
    runtime,
    waitUntil: options.waitUntil,
  };
}
