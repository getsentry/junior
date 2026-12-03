import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/chat/fan-out";
import type { SlackAdapter } from "@chat-adapter/slack";
import {
  createSlackTurnRuntime,
  type AssistantLifecycleEvent,
} from "@/chat/providers/slack/runtime";
import { createJuniorRuntimeServices } from "@/chat/app/services";
import type { JuniorRuntimeServiceOverrides } from "@/chat/app/services";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import { createSlackTurn } from "@/chat/providers/slack/turn";
import {
  initializeAssistantThread as initializeAssistantThreadImpl,
  refreshAssistantThreadContext as refreshAssistantThreadContextImpl,
} from "@/chat/slack/assistant-thread/lifecycle";
import {
  getLocationConfigurationService,
  getPersistedThreadState,
  persistThreadStateById,
} from "@/chat/runtime/thread-state";
import {
  createPrepareTurnState,
  type PreparedTurnState,
} from "@/chat/runtime/turn-preparation";
import { buildDeterministicTurnId } from "@/chat/runtime/turn";
import { recordSkippedConversationMessage } from "@/chat/runtime/conversation-message";
import { markConversationMessage } from "@/chat/services/conversation-memory";
import { cancelSubscriptions as cancelWatches } from "@/chat/events/store";
import { recordSubscribedReplyRoute } from "@/chat/conversations/projection";
import { createSlackDispatchTurnRunner } from "@/chat/slack/dispatch-turn";
import {
  ensureSlackMessageActorIdentity,
  getMessageActorIdentity,
} from "@/chat/services/message-actor-identity";
import { lookupSlackUser } from "@/chat/slack/user";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import type { PausedTurns } from "@/chat/task-execution/turn-wake";

export interface CreateSlackRuntimeOptions {
  app: AppContext;
  getSlackAdapter: () => SlackAdapter;
  now?: (() => number) | undefined;
  pausedTurns: PausedTurns;
  sendPluginTask: SendPluginTask;
  services?: JuniorRuntimeServiceOverrides | undefined;
  /** Keeps background work started by a turn alive. */
  waitUntil?: ((task: Promise<unknown>) => void) | undefined;
}

function clearSkippedTurnIfActive(
  conversation: PreparedTurnState["conversation"],
  messageId: string,
): void {
  if (
    conversation.processing.activeTurnId === buildDeterministicTurnId(messageId)
  ) {
    conversation.processing.activeTurnId = undefined;
  }
}

export function createSlackRuntime(options: CreateSlackRuntimeOptions) {
  const { bot } = options.app.config;
  const services = createJuniorRuntimeServices(options.app, options.services);
  const prepareTurnState = createPrepareTurnState(options.app, {
    hydrateConversationVisionContext:
      services.visionContext.hydrateConversationVisionContext,
    resolveBackfillMessageActors: async (messages, destination) => {
      if (destination.platform !== "slack") {
        throw new Error("Slack turn backfill requires a Slack destination");
      }
      await mapBounded(
        messages.filter((message) => {
          const actor = getMessageActorIdentity(message);
          return (
            !message.author.isMe &&
            Boolean(actor?.userId) &&
            !actor?.fullName &&
            !actor?.userName
          );
        }),
        (message) =>
          ensureSlackMessageActorIdentity(
            message,
            destination.teamId,
            (teamId, userId) => lookupSlackUser(options.app, teamId, userId),
          ),
      );
    },
    bot,
  });
  const executeSlackTurn = createSlackTurn({
    app: options.app,
    executeTurn: services.executeTurn,
    getSlackAdapter: options.getSlackAdapter,
    pausedTurns: options.pausedTurns,
    prepareTurnState,
    resolveUserAttachments: services.visionContext.resolveUserAttachments,
    sendPluginTask: options.sendPluginTask,
    waitUntil: options.waitUntil,
  });

  const runtime = createSlackTurnRuntime<
    PreparedTurnState,
    AssistantLifecycleEvent
  >({
    app: options.app,
    assistantUserName: bot.userName,
    cancelWatches: (input) => cancelWatches(options.app, input),
    getBotUserId: () => options.getSlackAdapter().botUserId,
    modelId: bot.modelId,
    now: options.now ?? (() => Date.now()),
    prepareTurnState,
    persistPreparedState: async ({ conversationId, preparedState }) => {
      await persistThreadStateById(options.app, conversationId, {
        conversation: preparedState.conversation,
      });
    },
    getPreparedConversationContext: (preparedState) =>
      preparedState.conversationContext,
    decideSubscribedReply: async (args) => {
      const decision = await services.subscribedReplyPolicy(args);
      if (decision.costUsd !== undefined && args.context.runId) {
        await recordSubscribedReplyRoute(options.app, {
          conversationId: args.context.conversationId,
          costUsd: decision.costUsd,
          reason: decision.reason,
          runId: args.context.runId,
          shouldReply: decision.shouldReply,
          ...(decision.shouldUnsubscribe !== undefined
            ? { shouldUnsubscribe: decision.shouldUnsubscribe }
            : undefined),
        });
      }
      return decision;
    },
    recordSkippedSteeringMessage: async ({
      conversationId,
      message,
      decision,
      text,
    }) => {
      const conversation = coerceThreadConversationState(
        await getPersistedThreadState(options.app, conversationId),
      );
      recordSkippedConversationMessage({
        conversation,
        message,
        skippedReason: decision.reason,
        text: text.userText,
      });
      await persistThreadStateById(options.app, conversationId, {
        conversation,
      });
    },
    recordSkippedSubscribedTurn: async ({
      conversationId,
      message,
      decision,
      completedAtMs,
      text,
    }) => {
      const conversation = coerceThreadConversationState(
        await getPersistedThreadState(options.app, conversationId),
      );
      recordSkippedConversationMessage({
        conversation,
        message,
        skippedReason: decision.reason,
        text: text.userText,
      });
      clearSkippedTurnIfActive(conversation, message.id);
      conversation.processing.lastCompletedAtMs = completedAtMs;
      await persistThreadStateById(options.app, conversationId, {
        conversation,
      });
    },
    onSubscribedMessageSkipped: async ({
      conversationId,
      message,
      preparedState,
      decision,
      completedAtMs,
    }) => {
      markConversationMessage(
        preparedState.conversation,
        preparedState.userMessageId,
        {
          replied: false,
          skippedReason: decision.reason,
        },
      );
      clearSkippedTurnIfActive(preparedState.conversation, message.id);
      preparedState.conversation.processing.lastCompletedAtMs = completedAtMs;
      await persistThreadStateById(options.app, conversationId, {
        conversation: preparedState.conversation,
      });
    },
    executeSlackTurn,
    initializeAssistantThread: async ({
      channelId,
      threadTs,
      sourceChannelId,
    }) => {
      await initializeAssistantThreadImpl({
        assistantName: bot.userName,
        channelId,
        threadTs,
        sourceChannelId,
        getSlackAdapter: options.getSlackAdapter,
      });
    },
    refreshAssistantThreadContext: async ({
      channelId,
      threadTs,
      sourceChannelId,
    }) => {
      await refreshAssistantThreadContextImpl({
        channelId,
        threadTs,
        sourceChannelId,
        getSlackAdapter: options.getSlackAdapter,
      });
    },
  });
  return {
    ...runtime,
    runDispatchTurn: createSlackDispatchTurnRunner(options.app, {
      getLocationConfiguration: (destination) =>
        getLocationConfigurationService(options.app, destination),
      getSlackAdapter: options.getSlackAdapter,
      executeSlackTurn,
    }),
  };
}
