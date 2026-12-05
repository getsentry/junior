/**
 * Slack provider runtime.
 *
 * This module owns inbound Slack routing decisions for mentions, subscribed
 * messages, assistant lifecycle events, and retryable turn pauses. It should
 * normalize text/queued context and decide reply vs silence while keeping
 * Pi/MCP internals and durable session storage behind injected services.
 */
import type { AppContext } from "@/app/context-types";
import type { Message, MessageContext, Thread } from "chat";
import type { Destination } from "@sentry/junior-plugin-api";
import { indexEndedTurnEvents } from "@/chat/conversations/event-embedding";
import { requireSlackDestination } from "@/chat/destination";
import { isExperimentalFeatureEnabled } from "@/chat/experimental";
import {
  getSubscribedReplyPreflightDecision,
  getThreadStopDecision,
} from "@/chat/services/subscribed-decision";
import { isProviderRetryError } from "@/chat/services/provider-error";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
import { SlackActionError } from "@/chat/slack/client";
import {
  buildDeterministicTurnId,
  getConversationTurnBoundaryError,
  isCooperativeTurnYieldError,
  isTurnInputDeferredError,
  isTurnInputCommitLostError,
} from "@/chat/runtime/turn";
import { logException, logWarn, withLogContext } from "@/chat/logging";
import { buildTurnErrorResponse } from "@/chat/services/turn-limit";
import { getSlackErrorObservabilityAttributes } from "@/chat/slack/errors";
import type {
  SubscribedReplyDecision,
  SubscribedReplyPolicy,
} from "@/chat/services/subscribed-reply-policy";
import {
  parseContent,
  replaceTopLevelText,
} from "@/chat/slack/message/content";
import {
  shouldKeepProcessingReactionForToolInvocation,
  takeOverProcessingReaction,
  type ProcessingReaction,
} from "@/chat/providers/slack/processing-reaction";
import {
  getTurnInputSpanAttributes,
  withTurnSpan,
  type TurnInputTelemetry,
} from "@/chat/task-execution/turn-telemetry";
import {
  getChannelId,
  getMessageTs,
  getRunId,
  getThreadId,
  getThreadTs,
  stripLeadingBotMention,
} from "@/chat/runtime/thread-context";
import { sendSlackReply } from "@/chat/slack/reply";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import {
  combineTurnText,
  type PrepareTurnStateInput,
  type QueuedTurnMessage,
  type TurnContext,
  type TurnMessageText,
  type TurnToolInvocation,
} from "@/chat/runtime/turn-input";
import { getMessageActorIdentity } from "@/chat/services/message-actor-identity";
import {
  createTurnLifecycle,
  type FailConversationTurnInput,
} from "@/chat/conversations/turn-lifecycle";
import { mapBounded } from "@/chat/fan-out";

export interface AssistantLifecycleEvent {
  channelId: string;
  context?: {
    channelId?: string | undefined;
  };
  threadId: string;
  threadTs: string;
  userId?: string;
}

export interface SteeringCandidateMessage {
  inboundMessageId: string;
  message: Message;
}

export interface ReplyHooks {
  beforeFirstResponsePost?: () => Promise<void>;
  drainSteeringMessages?: (
    accept: (
      messages: SteeringCandidateMessage[],
    ) => Promise<readonly string[]>,
  ) => Promise<void>;
  messageContext?: MessageContext;
  ack?: () => Promise<void>;
  onToolInvocation?: (invocation: TurnToolInvocation) => void;
  onTurnStatePersisted?: () => Promise<void>;
  isFinalAttempt?: boolean;
  shouldYield?: () => boolean;
  checkIn?: () => Promise<boolean>;
  stopSignal?: AbortSignal | undefined;
}

interface SteeringDrainContext {
  conversationContext?: string;
}

export interface SlackTurnOptions extends ReplyHooks {
  conversationId: string;
  destination: Destination;
  telemetry?: TurnInputTelemetry;
}

/** Sent when a stop decision unsubscribes a thread. */
export const THREAD_OPTOUT_ACK =
  "Understood. I'll stay out of this thread unless someone @mentions me again.";

/** Preserve retry/yield control flow for the durable worker boundary. */
function shouldRethrowTurnControlError(error: unknown): boolean {
  return (
    isCooperativeTurnYieldError(error) ||
    isTurnInputCommitLostError(error) ||
    isTurnInputDeferredError(error) ||
    isProviderRetryError(error)
  );
}

type RuntimeLogContext = Record<string, unknown> & {
  assistantUserName: string;
  conversationId?: string | undefined;
  destinationName?: string | undefined;
  messageConversationId?: string | undefined;
  modelId: string;
  runId?: string | undefined;
  userId?: string | undefined;
  userName?: string | undefined;
};

export interface SlackTurnRuntimeDependencies<TPreparedState> {
  /** Records Turn starts and ends in the Conversation events. */
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >;
  assistantUserName: string;
  cancelWatches: (input: { conversationId: string }) => Promise<void>;
  getBotUserId: () => string | undefined;
  getPreparedConversationContext: (
    preparedState: TPreparedState,
  ) => string | undefined;
  initializeAssistantThread: (event: {
    channelId: string;
    sourceChannelId?: string | undefined;
    threadId: string;
    threadTs: string;
  }) => Promise<void>;
  refreshAssistantThreadContext: (event: {
    channelId: string;
    sourceChannelId?: string | undefined;
    threadId: string;
    threadTs: string;
  }) => Promise<void>;
  modelId: string;
  now: () => number;
  recordSkippedSteeringMessage: (args: {
    conversationId: string;
    decision: SubscribedReplyDecision;
    message: Message;
    text: TurnMessageText;
  }) => Promise<void>;
  recordSkippedSubscribedTurn: (args: {
    completedAtMs: number;
    conversationId: string;
    decision: SubscribedReplyDecision;
    message: Message;
    text: TurnMessageText;
  }) => Promise<void>;
  onSubscribedMessageSkipped: (args: {
    completedAtMs: number;
    conversationId: string;
    decision: SubscribedReplyDecision;
    message: Message;
    preparedState: TPreparedState;
  }) => Promise<void>;
  persistPreparedState: (args: {
    conversationId: string;
    preparedState: TPreparedState;
  }) => Promise<void>;
  prepareTurnState: (args: PrepareTurnStateInput) => Promise<TPreparedState>;
  executeSlackTurn: (
    thread: Thread,
    message: Message,
    options: {
      beforeFirstResponsePost?: (() => Promise<void>) | undefined;
      conversationId: string;
      destination: Destination;
      explicitMention?: boolean;
      ack?: () => Promise<void>;
      onToolInvocation?: (invocation: TurnToolInvocation) => void;
      onTurnCompleted?: () => Promise<void>;
      onTurnStatePersisted?: (() => Promise<void>) | undefined;
      preparedState?: TPreparedState;
      queuedMessages?: QueuedTurnMessage[];
      drainSteeringMessages?:
        | ((
            accept: (messages: QueuedTurnMessage[]) => Promise<void>,
            context?: SteeringDrainContext,
          ) => Promise<QueuedTurnMessage[]>)
        | undefined;
      shouldYield?: (() => boolean) | undefined;
      checkIn?: (() => Promise<boolean>) | undefined;
      stopSignal?: AbortSignal | undefined;
    },
  ) => Promise<void>;
  decideSubscribedReply: SubscribedReplyPolicy;
}

/**
 * Convert skipped Slack messages into the same raw/user text pair as the active
 * message so mention detection and prompt text see consistent inputs.
 */
function getQueuedMessages(
  context: MessageContext | undefined,
  options: {
    botUserId?: string | undefined;
    botUserName: string;
    explicitMention: boolean;
  },
): QueuedTurnMessage[] {
  return (context?.skipped ?? []).map((message) => {
    const content = parseContent(message);
    const stripped = stripLeadingBotMention(
      stripLeadingSteeringOverride(content.topLevelText),
      {
        botUserId: options.botUserId,
        botUserName: options.botUserName,
        stripLeadingSlackMentionToken:
          options.explicitMention || Boolean(message.isMention),
      },
    );
    return {
      explicitMention: Boolean(message.isMention),
      message,
      rawText: content.text,
      userText: replaceTopLevelText(content, stripped),
    };
  });
}

function getQueuedMessagesFromSlackMessages(
  messages: Message[],
  options: {
    botUserId?: string | undefined;
    botUserName: string;
    explicitMention: boolean;
  },
): QueuedTurnMessage[] {
  return getQueuedMessages(
    { skipped: messages, totalSinceLastHandler: messages.length },
    options,
  );
}

interface SteeringMessageDecision {
  context: TurnContext;
  decision: SubscribedReplyDecision;
  inboundMessageId: string;
  message: Message;
  text: TurnMessageText;
}

interface SteeringMessageSelection {
  accepted: Array<{
    inboundMessageId: string;
    message: Message;
  }>;
  skipped: SteeringMessageDecision[];
}

/** Drain explicit mailbox interruptions after applying subscribed reply policy. */
function createAcceptedSteeringDrain(
  hooks: ReplyHooks,
  options: {
    botUserId?: string | undefined;
    botUserName: string;
    explicitMention: boolean;
    onAcceptedForProcessing?: (messages: Message[]) => Promise<void>;
    onSkipped?: (messages: SteeringMessageDecision[]) => Promise<void>;
    selectMessages: (
      messages: SteeringCandidateMessage[],
      context?: SteeringDrainContext,
    ) => Promise<SteeringMessageSelection>;
  },
):
  | ((
      accept: (messages: QueuedTurnMessage[]) => Promise<void>,
      context?: SteeringDrainContext,
    ) => Promise<QueuedTurnMessage[]>)
  | undefined {
  if (!hooks.drainSteeringMessages) {
    return undefined;
  }

  return async (accept, context) => {
    let interruptedMessages: Message[] | undefined;
    await hooks.drainSteeringMessages!(async (messages) => {
      const selection = await options.selectMessages(messages, context);
      await options.onSkipped?.(selection.skipped);
      const interrupted = selection.accepted.map(
        (accepted) => accepted.message,
      );
      await accept(getQueuedMessagesFromSlackMessages(interrupted, options));
      interruptedMessages = interrupted;
      await options.onAcceptedForProcessing?.(interrupted);
      return [
        ...selection.accepted.map((accepted) => accepted.inboundMessageId),
        ...selection.skipped.map((skipped) => skipped.inboundMessageId),
      ];
    });
    return getQueuedMessagesFromSlackMessages(
      interruptedMessages ?? [],
      options,
    );
  };
}

export interface SlackTurnRuntime<
  _TPreparedState,
  TAssistantEvent extends AssistantLifecycleEvent = AssistantLifecycleEvent,
> {
  handleAssistantContextChanged: (event: TAssistantEvent) => Promise<void>;
  handleAssistantThreadStarted: (event: TAssistantEvent) => Promise<void>;
  handleNewMention: (
    thread: Thread,
    message: Message,
    hooks: SlackTurnOptions,
  ) => Promise<void>;
  /** Webhook entry for subscribed Slack Message traffic. */
  handleSubscribedMessage: (
    thread: Thread,
    message: Message,
    hooks: SlackTurnOptions,
  ) => Promise<void>;
}

function buildLogContext(
  deps: Pick<
    SlackTurnRuntimeDependencies<unknown>,
    "assistantUserName" | "modelId"
  >,
  args: {
    channelId?: string | undefined;
    actorId?: string | undefined;
    actorUserName?: string | undefined;
    conversationId?: string | undefined;
    threadId?: string | undefined;
    runId?: string | undefined;
  },
): RuntimeLogContext {
  return {
    conversationId: args.conversationId,
    messageConversationId: args.threadId,
    userId: args.actorId,
    userName: args.actorUserName,
    destinationName: args.channelId,
    runId: args.runId,
    assistantUserName: deps.assistantUserName,
    modelId: deps.modelId,
  };
}

function actorUserName(message: Message): string | undefined {
  return getMessageActorIdentity(message)?.userName;
}

/** Build the Slack event runtime that routes mentions and subscribed messages. */
export function createSlackTurnRuntime<
  TPreparedState,
  TAssistantEvent extends AssistantLifecycleEvent = AssistantLifecycleEvent,
>(
  deps: SlackTurnRuntimeDependencies<TPreparedState>,
): SlackTurnRuntime<TPreparedState, TAssistantEvent> {
  const turnLifecycle = createTurnLifecycle(deps.app);
  const logContext = (args: {
    channelId?: string | undefined;
    actorId?: string | undefined;
    actorUserName?: string | undefined;
    conversationId?: string | undefined;
    threadId?: string | undefined;
    runId?: string | undefined;
  }): RuntimeLogContext => buildLogContext(deps, args);

  /** Unsubscribe the thread and cancel resource watches for a stop decision. */
  const maybeHandleThreadOptOutDecision = async (args: {
    beforeFirstResponsePost?: (() => Promise<void>) | undefined;
    conversationId: string;
    decision?: { shouldUnsubscribe?: boolean };
    thread: Thread;
  }): Promise<boolean> => {
    if (!args.decision?.shouldUnsubscribe) {
      return false;
    }

    await deps.cancelWatches({ conversationId: args.conversationId });
    await args.thread.unsubscribe();
    await args.beforeFirstResponsePost?.();
    await args.thread.post(THREAD_OPTOUT_ACK);
    return true;
  };

  const failConversationTurn = async (args: {
    conversationId: string;
    eventId: string;
    failureCode: FailConversationTurnInput["failureCode"];
    message: Message;
  }): Promise<void> => {
    await turnLifecycle.fail({
      conversationId: args.conversationId,
      createdAtMs: deps.now(),
      eventId: args.eventId,
      failureCode: args.failureCode,
      turnId: buildDeterministicTurnId(args.message.id),
    });
  };

  const createToolInvocationHook = (
    processingReaction: ProcessingReaction,
    hooks: ReplyHooks,
  ) => {
    return (invocation: TurnToolInvocation): void => {
      if (shouldKeepProcessingReactionForToolInvocation(deps.app, invocation)) {
        processingReaction.keep();
      }
      hooks.onToolInvocation?.(invocation);
    };
  };

  const stopProcessingReactions = async (
    processingReactions: ProcessingReaction[],
  ): Promise<void> => {
    await mapBounded(processingReactions, (reaction) => reaction.stop());
  };

  const completeProcessingReactions = async (
    processingReactions: ProcessingReaction[],
  ): Promise<void> => {
    await mapBounded(processingReactions, (reaction) => reaction.complete());
  };

  const createProcessingReactionTracker = (
    thread: Thread,
    destination: Destination,
  ) => {
    const { teamId } = requireSlackDestination(
      destination,
      "Slack processing reaction",
    );
    const processingReactions: ProcessingReaction[] = [];
    const processingReactionByMessage = new Map<string, ProcessingReaction>();

    return {
      start: async (
        _context: RuntimeLogContext,
        targetMessage: Message,
      ): Promise<ProcessingReaction> => {
        const channelId = getChannelId(thread, targetMessage);
        const messageTs = getMessageTs(targetMessage);
        const reactionKey =
          channelId && messageTs ? `${channelId}:${messageTs}` : undefined;
        if (reactionKey) {
          const existing = processingReactionByMessage.get(reactionKey);
          if (existing) {
            return existing;
          }
        }

        const started = await takeOverProcessingReaction(deps.app, {
          message: targetMessage,
          state: deps.app.state,
          teamId,
          thread,
        });
        processingReactions.push(started);
        if (reactionKey) {
          processingReactionByMessage.set(reactionKey, started);
        }
        return started;
      },
      completeAll: () => completeProcessingReactions(processingReactions),
      stopAll: () => stopProcessingReactions(processingReactions),
    };
  };

  const postFallbackErrorReplyWithLogging = async (args: {
    conversationId: string;
    thread: Thread;
    message: Message;
    eventId: string;
    error?: unknown;
    postFailureEventName:
      | "mention.handler.failure_reply_post.failed"
      | "subscribed_message.handler.failure_reply_post.failed";
  }): Promise<void> => {
    try {
      const channelId = getChannelId(args.thread, args.message);
      if (!channelId) {
        throw new Error("Slack fallback error reply requires a channel id");
      }
      const threadTs = getThreadTs(args.message);
      await sendSlackReply(deps.app, {
        channelId,
        conversationId: args.conversationId,
        text: buildTurnErrorResponse(deps.app, args.error, args.eventId),
        ...(threadTs ? { threadTs } : undefined),
      });
    } catch (postError) {
      logException(postError, args.postFailureEventName, {
        "app.slack.reply_stage": "error_fallback_post",
        "app.error.original_event_id": args.eventId,
        ...getSlackErrorObservabilityAttributes(postError),
      });
      throw postError;
    }
  };

  const decideSteeringMessage = async (
    thread: Thread,
    candidate: SteeringCandidateMessage,
    conversationContext: string | undefined,
    conversationId: string,
  ): Promise<{
    context: TurnContext;
    decision: SubscribedReplyDecision;
    text: TurnMessageText;
  }> => {
    const { message } = candidate;
    const context: TurnContext = {
      conversationId,
      threadId: getThreadId(thread, message),
      actorId: message.author.userId,
      channelId: getChannelId(thread, message),
      runId: getRunId(thread, message),
    };
    const content = parseContent(message);
    const strippedUserText = stripLeadingBotMention(
      stripLeadingSteeringOverride(content.topLevelText),
      {
        botUserId: deps.getBotUserId(),
        botUserName: deps.assistantUserName,
        stripLeadingSlackMentionToken: Boolean(message.isMention),
      },
    );
    const text: TurnMessageText = {
      rawText: content.text,
      userText: replaceTopLevelText(content, strippedUserText),
    };
    const decision = await deps.decideSubscribedReply({
      rawText: text.rawText,
      text: text.userText,
      conversationContext,
      hasAttachments: content.hasAttachments,
      isExplicitMention: true,
      context,
    });
    return {
      context,
      decision,
      text,
    };
  };

  const logSkippedSubscribedDecision = (args: {
    context: TurnContext;
    decision: SubscribedReplyDecision;
    message: Message;
  }): void => {
    withLogContext(
      logContext({
        conversationId: args.context.conversationId,
        threadId: args.context.threadId,
        actorId: args.context.actorId,
        actorUserName: actorUserName(args.message),
        channelId: args.context.channelId,
        runId: args.context.runId,
      }),
      () => {
        logWarn("subscribed_message.reply.skipped", {
          "app.decision.reason": args.decision.reason,
        });
      },
    );
  };

  /** Persist the skip decision at the same boundary that a reply would update. */
  const skipSubscribedMessage = async (args: {
    conversationId: string;
    message: Message;
    decision: SubscribedReplyDecision;
    context: TurnContext;
    ack?: (() => Promise<void>) | undefined;
    preparedState?: TPreparedState;
    text: TurnMessageText;
  }): Promise<void> => {
    const completedAtMs = deps.now();
    logSkippedSubscribedDecision(args);
    if (args.preparedState) {
      await deps.onSubscribedMessageSkipped({
        conversationId: args.conversationId,
        message: args.message,
        decision: args.decision,
        preparedState: args.preparedState,
        completedAtMs,
      });
    } else {
      await deps.recordSkippedSubscribedTurn({
        conversationId: args.conversationId,
        message: args.message,
        decision: args.decision,
        text: args.text,
        completedAtMs,
      });
    }
    // Mark the inbound mailbox messages as consumed even though we are not
    // replying. Without this, completeConversationWork sees pendingMessages > 0
    // and re-enqueues indefinitely — an infinite loop for every skipped message.
    await args.ack?.();
  };

  const selectAcceptedSteeringMessages = async (args: {
    conversationContext: string | undefined;
    conversationId: string;
    messages: SteeringCandidateMessage[];
    thread: Thread;
  }): Promise<SteeringMessageSelection> => {
    const selected: SteeringMessageDecision[] = await mapBounded(
      args.messages,
      async (candidate) => {
        const decision = await decideSteeringMessage(
          args.thread,
          candidate,
          args.conversationContext,
          args.conversationId,
        );
        return {
          context: decision.context,
          decision: decision.decision,
          inboundMessageId: candidate.inboundMessageId,
          message: candidate.message,
          text: decision.text,
        };
      },
    );
    if (selected.some((message) => message.decision.shouldUnsubscribe)) {
      return {
        accepted: [],
        skipped: selected.map((message) =>
          message.decision.shouldReply
            ? {
                ...message,
                decision: {
                  shouldReply: false,
                  reason: "thread_opt_out:batch opt-out",
                },
              }
            : message,
        ),
      };
    }
    return {
      accepted: selected
        .filter((message) => message.decision.shouldReply)
        .map((message) => ({
          inboundMessageId: message.inboundMessageId,
          message: message.message,
        })),
      skipped: selected.filter((message) => !message.decision.shouldReply),
    };
  };

  /** Persist skipped steering before mailbox commit, without reactions or injection. */
  const handleSkippedSteeringMessages = async (args: {
    beforeFirstResponsePost?: (() => Promise<void>) | undefined;
    conversationId: string;
    pending: SteeringMessageDecision[];
    skipped: SteeringMessageDecision[];
    thread: Thread;
  }): Promise<void> => {
    for (const skipped of args.skipped) {
      // oxlint-disable-next-line no-await-in-loop -- Handle skipped messages in arrival order.
      await maybeHandleThreadOptOutDecision({
        conversationId: args.conversationId,
        thread: args.thread,
        decision: skipped.decision,
        beforeFirstResponsePost: args.beforeFirstResponsePost,
      });
      logSkippedSubscribedDecision(skipped);
      // oxlint-disable-next-line no-await-in-loop -- Handle skipped messages in arrival order.
      await deps.recordSkippedSteeringMessage({
        conversationId: args.conversationId,
        message: skipped.message,
        decision: skipped.decision,
        text: skipped.text,
      });
      args.pending.push(skipped);
    }
  };

  /** Reapply skipped steering after final turn persistence so replayed state keeps skipped context. */
  const flushSkippedSteeringMessagesBestEffort = async (args: {
    context: RuntimeLogContext;
    conversationId: string;
    pending: SteeringMessageDecision[];
  }): Promise<void> => {
    try {
      while (args.pending.length > 0) {
        const skipped = args.pending.shift()!;
        // oxlint-disable-next-line no-await-in-loop -- Record skipped messages in arrival order.
        await deps.recordSkippedSteeringMessage({
          conversationId: args.conversationId,
          message: skipped.message,
          decision: skipped.decision,
          text: skipped.text,
        });
      }
    } catch (error) {
      withLogContext(args.context, () => {
        logException(error, "agent.turn.steering_flush.failed");
      });
    }
  };

  return {
    async handleNewMention(
      thread: Thread,
      message: Message,
      hooks: SlackTurnOptions,
    ): Promise<void> {
      const { conversationId } = hooks;
      const processingReactions = createProcessingReactionTracker(
        thread,
        hooks.destination,
      );
      let processingReaction: ProcessingReaction | undefined;
      const skippedSteeringMessages: SteeringMessageDecision[] = [];
      let completed = false;
      let acked = false;
      // A failure that ends the Turn; a retried attempt does not end it.
      let failedTurnEnded = false;
      const onTurnCompleted = async (): Promise<void> => {
        completed = true;
        await flushSkippedSteeringMessagesBestEffort({
          conversationId,
          pending: skippedSteeringMessages,
          context: logContext({
            conversationId,
            threadId: getThreadId(thread, message),
            actorId: message.author.userId,
            actorUserName: actorUserName(message),
            channelId: getChannelId(thread, message),
            runId: getRunId(thread, message),
          }),
        });
      };
      try {
        const threadId = getThreadId(thread, message);
        const channelId = getChannelId(thread, message);
        const runId = getRunId(thread, message);
        const context = logContext({
          conversationId,
          threadId,
          channelId,
          actorId: message.author.userId,
          actorUserName: actorUserName(message),
          runId,
        });
        await thread.subscribe();
        processingReaction = await processingReactions.start(context, message);
        const toolInvocationHook = createToolInvocationHook(
          processingReaction,
          hooks,
        );

        await withTurnSpan(context, hooks.telemetry, async (set) => {
          const turnStartedAtMs = deps.now();
          if (hooks.telemetry) {
            set(getTurnInputSpanAttributes(hooks.telemetry, turnStartedAtMs));
          }
          const queuedMessages = getQueuedMessages(hooks.messageContext, {
            botUserId: deps.getBotUserId(),
            botUserName: deps.assistantUserName,
            explicitMention: true,
          });
          let queuedProcessingReactionsStarted = false;
          const startQueuedProcessingReactions = async (): Promise<void> => {
            if (queuedProcessingReactionsStarted) {
              return;
            }
            queuedProcessingReactionsStarted = true;
            await mapBounded(queuedMessages, (queued) =>
              processingReactions.start(context, queued.message),
            );
          };
          const ack = async (): Promise<void> => {
            await hooks.ack?.();
            acked = true;
            await startQueuedProcessingReactions();
          };
          const drainSteeringMessages = createAcceptedSteeringDrain(hooks, {
            botUserId: deps.getBotUserId(),
            botUserName: deps.assistantUserName,
            explicitMention: true,
            onAcceptedForProcessing: async (messages) => {
              await mapBounded(messages, (drainedMessage) =>
                processingReactions.start(context, drainedMessage),
              );
            },
            onSkipped: (skipped) =>
              handleSkippedSteeringMessages({
                beforeFirstResponsePost: hooks.beforeFirstResponsePost,
                conversationId,
                pending: skippedSteeringMessages,
                skipped,
                thread,
              }),
            selectMessages: (messages, drainContext) =>
              selectAcceptedSteeringMessages({
                conversationContext: drainContext?.conversationContext,
                conversationId,
                messages,
                thread,
              }),
          });
          await deps.executeSlackTurn(thread, message, {
            explicitMention: true,
            beforeFirstResponsePost: hooks.beforeFirstResponsePost,
            conversationId,
            destination: hooks.destination,
            queuedMessages,
            ack,
            onToolInvocation: toolInvocationHook,
            onTurnCompleted,
            drainSteeringMessages,
            onTurnStatePersisted: hooks.onTurnStatePersisted,
            shouldYield: hooks.shouldYield,
            checkIn: hooks.checkIn,
            stopSignal: hooks.stopSignal,
          });
        });
      } catch (error) {
        const failureLogContext = logContext({
          conversationId,
          threadId: getThreadId(thread, message),
          actorId: message.author.userId,
          actorUserName: actorUserName(message),
          channelId: getChannelId(thread, message),
          runId: getRunId(thread, message),
        });
        const classifiedFailure = getConversationTurnBoundaryError(error);
        const failureCause = classifiedFailure?.cause ?? error;
        if (shouldRethrowTurnControlError(failureCause)) {
          throw failureCause;
        }
        failedTurnEnded = true;
        if (failureCause instanceof AuthorizationFlowDisabledError) {
          return;
        }
        const failureCode =
          classifiedFailure?.failureCode ?? "agent_run_failed";
        if (
          failureCause instanceof SlackActionError &&
          failureCause.code === "read_only_channel"
        ) {
          withLogContext(failureLogContext, () => {
            logWarn("mention.handler.skipped", {
              "app.decision.reason": "read_only_channel",
            });
          });
          return;
        }
        const eventId =
          classifiedFailure?.eventId ??
          withLogContext(failureLogContext, () =>
            logException(failureCause, "mention.handler.failed"),
          );
        if (!acked && hooks.isFinalAttempt === false) {
          // The mailbox redelivers this message; only the final bounded
          // attempt posts the visible failure reply.
          failedTurnEnded = false;
          return;
        }
        if (!eventId) {
          throw new Error(
            "Sentry did not return an event ID for mention.handler.failed",
            { cause: error },
          );
        }
        let lifecycleError: unknown;
        try {
          await failConversationTurn({
            conversationId,
            eventId,
            failureCode,
            message,
          });
        } catch (error) {
          lifecycleError = error;
        }
        await hooks.beforeFirstResponsePost?.();
        await postFallbackErrorReplyWithLogging({
          conversationId,
          thread,
          message,
          eventId,
          error: failureCause,
          postFailureEventName: "mention.handler.failure_reply_post.failed",
        });
        if (lifecycleError) throw lifecycleError;
      } finally {
        if (completed) {
          await processingReactions.completeAll();
        } else {
          await flushSkippedSteeringMessagesBestEffort({
            conversationId,
            pending: skippedSteeringMessages,
            context: logContext({
              conversationId,
              threadId: getThreadId(thread, message),
              actorId: message.author.userId,
              actorUserName: actorUserName(message),
              channelId: getChannelId(thread, message),
              runId: getRunId(thread, message),
            }),
          });
          await processingReactions.stopAll();
        }
        // Index after the fallback reply, even when posting it throws.
        if (failedTurnEnded) {
          await indexEndedTurnEvents(deps.app, {
            conversationId,
            turnId: buildDeterministicTurnId(message.id),
          });
        }
      }
    },

    async handleSubscribedMessage(
      thread: Thread,
      message: Message,
      hooks: SlackTurnOptions,
    ): Promise<void> {
      const { conversationId } = hooks;
      const processingReactions = createProcessingReactionTracker(
        thread,
        hooks.destination,
      );
      let processingReaction: ProcessingReaction | undefined;
      const skippedSteeringMessages: SteeringMessageDecision[] = [];
      let completed = false;
      let acked = false;
      // A failure that ends the Turn; a retried attempt does not end it.
      let failedTurnEnded = false;
      const onTurnCompleted = async (): Promise<void> => {
        completed = true;
        await flushSkippedSteeringMessagesBestEffort({
          conversationId,
          pending: skippedSteeringMessages,
          context: logContext({
            conversationId,
            threadId: getThreadId(thread, message),
            actorId: message.author.userId,
            actorUserName: actorUserName(message),
            channelId: getChannelId(thread, message),
            runId: getRunId(thread, message),
          }),
        });
      };
      try {
        const threadId = getThreadId(thread, message);
        const channelId = getChannelId(thread, message);
        const runId = getRunId(thread, message);
        const actorId = message.author.userId;
        const turnContext = logContext({
          conversationId,
          threadId,
          actorId,
          actorUserName: actorUserName(message),
          channelId,
          runId,
        });
        await withTurnSpan(turnContext, hooks.telemetry, async (set) => {
          const turnStartedAtMs = deps.now();
          if (hooks.telemetry) {
            set(getTurnInputSpanAttributes(hooks.telemetry, turnStartedAtMs));
          }
          // This path can run router/vision model calls before
          // executeSlackTurn() opens the main reply span.
          const content = parseContent(message);
          const strippedUserText = stripLeadingBotMention(
            stripLeadingSteeringOverride(content.topLevelText),
            {
              botUserId: deps.getBotUserId(),
              botUserName: deps.assistantUserName,
              stripLeadingSlackMentionToken: Boolean(message.isMention),
            },
          );
          const currentText: TurnMessageText = {
            rawText: content.text,
            userText: replaceTopLevelText(content, strippedUserText),
          };
          const threadContext: TurnContext = {
            conversationId,
            threadId,
            actorId,
            channelId,
            runId,
          };
          const queuedMessages = getQueuedMessages(hooks.messageContext, {
            botUserId: deps.getBotUserId(),
            botUserName: deps.assistantUserName,
            explicitMention: Boolean(message.isMention),
          });
          const combinedText = combineTurnText(queuedMessages, currentText);
          const turnIsExplicitMention =
            Boolean(message.isMention) ||
            queuedMessages.some((queued) => queued.explicitMention);
          // Joined deferred text can hide a bare `stop`. Check each body alone.
          const stopDecision = [
            ...queuedMessages,
            { ...currentText, explicitMention: Boolean(message.isMention) },
          ]
            .map((entry) =>
              getThreadStopDecision({
                botUserName: deps.assistantUserName,
                rawText: entry.rawText,
                text: entry.userText,
                isExplicitMention: entry.explicitMention,
              }),
            )
            .find((decision) => decision?.shouldUnsubscribe);
          if (stopDecision) {
            const decision: SubscribedReplyDecision = {
              shouldReply: false,
              shouldUnsubscribe: true,
              reason: stopDecision.reasonDetail
                ? `${stopDecision.reason}:${stopDecision.reasonDetail}`
                : stopDecision.reason,
            };
            await maybeHandleThreadOptOutDecision({
              conversationId,
              thread,
              decision,
              beforeFirstResponsePost: hooks.beforeFirstResponsePost,
            });
            await skipSubscribedMessage({
              conversationId,
              message,
              decision,
              context: threadContext,
              ack: hooks.ack,
              text: combinedText,
            });
            return;
          }
          const preflightDecision = getSubscribedReplyPreflightDecision({
            botUserName: deps.assistantUserName,
            rawText: combinedText.rawText,
            text: combinedText.userText,
            isExplicitMention: turnIsExplicitMention,
          });

          if (preflightDecision && !preflightDecision.shouldReply) {
            const reason = preflightDecision.reasonDetail
              ? `${preflightDecision.reason}:${preflightDecision.reasonDetail}`
              : preflightDecision.reason;
            await skipSubscribedMessage({
              conversationId,
              message,
              decision: { shouldReply: false, reason },
              context: threadContext,
              ack: hooks.ack,
              text: combinedText,
            });
            return;
          }

          // When non-mention replies are off, skip prepare and stay quiet unless
          // the decision unsubscribes the thread (!stop).
          if (
            !turnIsExplicitMention &&
            !isExperimentalFeatureEnabled(deps.app, "passive-routing")
          ) {
            const decision = await deps.decideSubscribedReply({
              rawText: combinedText.rawText,
              text: combinedText.userText,
              hasAttachments:
                content.hasAttachments ||
                queuedMessages.some(
                  (queued) => queued.message.attachments.length > 0,
                ),
              isExplicitMention: false,
              context: threadContext,
            });
            await maybeHandleThreadOptOutDecision({
              conversationId,
              thread,
              decision,
              beforeFirstResponsePost: hooks.beforeFirstResponsePost,
            });
            await skipSubscribedMessage({
              conversationId,
              message,
              decision,
              context: threadContext,
              ack: hooks.ack,
              text: combinedText,
            });
            return;
          }

          const preparedState = await deps.prepareTurnState({
            thread,
            message,
            text: currentText,
            explicitMention: Boolean(message.isMention),
            destination: hooks.destination,
            context: threadContext,
            queuedMessages,
          });

          await deps.persistPreparedState({
            conversationId,
            preparedState,
          });

          const decision: SubscribedReplyDecision =
            await deps.decideSubscribedReply({
              rawText: combinedText.rawText,
              text: combinedText.userText,
              conversationContext:
                deps.getPreparedConversationContext(preparedState),
              hasAttachments:
                content.hasAttachments ||
                queuedMessages.some(
                  (queued) => queued.message.attachments.length > 0,
                ),
              isExplicitMention: turnIsExplicitMention,
              context: threadContext,
            });

          if (
            await maybeHandleThreadOptOutDecision({
              conversationId,
              thread,
              decision,
              beforeFirstResponsePost: hooks.beforeFirstResponsePost,
            })
          ) {
            await skipSubscribedMessage({
              conversationId,
              message,
              decision,
              context: threadContext,
              ack: hooks.ack,
              preparedState,
              text: combinedText,
            });
            return;
          }

          if (!decision.shouldReply) {
            await skipSubscribedMessage({
              conversationId,
              message,
              decision,
              context: threadContext,
              ack: hooks.ack,
              preparedState,
              text: combinedText,
            });
            return;
          }

          const conversationContext =
            deps.getPreparedConversationContext(preparedState);
          const drainSteeringMessages = createAcceptedSteeringDrain(hooks, {
            botUserId: deps.getBotUserId(),
            botUserName: deps.assistantUserName,
            explicitMention: Boolean(message.isMention),
            onAcceptedForProcessing: async (messages) => {
              await mapBounded(messages, (drainedMessage) =>
                processingReactions.start(turnContext, drainedMessage),
              );
            },
            onSkipped: (skipped) =>
              handleSkippedSteeringMessages({
                beforeFirstResponsePost: hooks.beforeFirstResponsePost,
                conversationId,
                pending: skippedSteeringMessages,
                skipped,
                thread,
              }),
            selectMessages: (messages, drainContext) =>
              selectAcceptedSteeringMessages({
                conversationContext:
                  drainContext?.conversationContext ?? conversationContext,
                conversationId,
                messages,
                thread,
              }),
          });
          processingReaction = await processingReactions.start(
            turnContext,
            message,
          );
          let queuedProcessingReactionsStarted = false;
          const startQueuedProcessingReactions = async (): Promise<void> => {
            if (queuedProcessingReactionsStarted) {
              return;
            }
            queuedProcessingReactionsStarted = true;
            await mapBounded(queuedMessages, (queued) =>
              processingReactions.start(turnContext, queued.message),
            );
          };
          const ack = async (): Promise<void> => {
            await hooks.ack?.();
            acked = true;
            await startQueuedProcessingReactions();
          };
          const toolInvocationHook = createToolInvocationHook(
            processingReaction,
            hooks,
          );

          await deps.executeSlackTurn(thread, message, {
            explicitMention: Boolean(message.isMention),
            conversationId,
            destination: hooks.destination,
            preparedState,
            beforeFirstResponsePost: hooks.beforeFirstResponsePost,
            queuedMessages,
            ack,
            onToolInvocation: toolInvocationHook,
            onTurnCompleted,
            drainSteeringMessages,
            onTurnStatePersisted: hooks.onTurnStatePersisted,
            shouldYield: hooks.shouldYield,
            checkIn: hooks.checkIn,
            stopSignal: hooks.stopSignal,
          });
        });
      } catch (error) {
        const failureLogContext = logContext({
          conversationId,
          threadId: getThreadId(thread, message),
          actorId: message.author.userId,
          actorUserName: actorUserName(message),
          channelId: getChannelId(thread, message),
          runId: getRunId(thread, message),
        });
        const classifiedFailure = getConversationTurnBoundaryError(error);
        const failureCause = classifiedFailure?.cause ?? error;
        if (shouldRethrowTurnControlError(failureCause)) {
          throw failureCause;
        }
        failedTurnEnded = true;
        if (failureCause instanceof AuthorizationFlowDisabledError) {
          return;
        }
        const failureCode =
          classifiedFailure?.failureCode ?? "agent_run_failed";
        if (
          failureCause instanceof SlackActionError &&
          failureCause.code === "read_only_channel"
        ) {
          withLogContext(failureLogContext, () => {
            logWarn("subscribed_message.handler.skipped", {
              "app.decision.reason": "read_only_channel",
            });
          });
          return;
        }
        const eventId =
          classifiedFailure?.eventId ??
          withLogContext(failureLogContext, () =>
            logException(failureCause, "subscribed_message.handler.failed"),
          );
        if (!acked && hooks.isFinalAttempt === false) {
          // The mailbox redelivers this message; only the final bounded
          // attempt posts the visible failure reply.
          failedTurnEnded = false;
          return;
        }
        if (!eventId) {
          throw new Error(
            "Sentry did not return an event ID for subscribed_message.handler.failed",
            { cause: error },
          );
        }
        let lifecycleError: unknown;
        try {
          await failConversationTurn({
            conversationId,
            eventId,
            failureCode,
            message,
          });
        } catch (error) {
          lifecycleError = error;
        }
        await hooks.beforeFirstResponsePost?.();
        await postFallbackErrorReplyWithLogging({
          conversationId,
          thread,
          message,
          eventId,
          error: failureCause,
          postFailureEventName:
            "subscribed_message.handler.failure_reply_post.failed",
        });
        if (lifecycleError) throw lifecycleError;
      } finally {
        if (completed) {
          await processingReactions.completeAll();
        } else {
          await flushSkippedSteeringMessagesBestEffort({
            conversationId,
            pending: skippedSteeringMessages,
            context: logContext({
              conversationId,
              threadId: getThreadId(thread, message),
              actorId: message.author.userId,
              actorUserName: actorUserName(message),
              channelId: getChannelId(thread, message),
              runId: getRunId(thread, message),
            }),
          });
          await processingReactions.stopAll();
        }
        // Index after the fallback reply, even when posting it throws.
        if (failedTurnEnded) {
          await indexEndedTurnEvents(deps.app, {
            conversationId,
            turnId: buildDeterministicTurnId(message.id),
          });
        }
      }
    },

    async handleAssistantThreadStarted(event: TAssistantEvent): Promise<void> {
      await withLogContext(
        logContext({
          threadId: event.threadId,
          actorId: event.userId,
          channelId: event.channelId,
        }),
        async () => {
          try {
            await deps.initializeAssistantThread({
              threadId: event.threadId,
              channelId: event.channelId,
              threadTs: event.threadTs,
              sourceChannelId: event.context?.channelId,
            });
          } catch (error) {
            logException(error, "assistant.thread.initialization.failed");
          }
        },
      );
    },

    async handleAssistantContextChanged(event: TAssistantEvent): Promise<void> {
      await withLogContext(
        logContext({
          threadId: event.threadId,
          actorId: event.userId,
          channelId: event.channelId,
        }),
        async () => {
          try {
            await deps.refreshAssistantThreadContext({
              threadId: event.threadId,
              channelId: event.channelId,
              threadTs: event.threadTs,
              sourceChannelId: event.context?.channelId,
            });
          } catch (error) {
            logException(error, "assistant.context.refresh.failed");
          }
        },
      );
    },
  };
}
