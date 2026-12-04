/**
 * Resume a Slack Turn from saved Run state.
 *
 * Resumed Turns load their saved Run while holding the Slack thread lock.
 * Status notices are best effort. Completed assistant replies and
 * authorization pause notices use `sendSlackReply` so the footer stays
 * consistent.
 */
import type { AppContext } from "@/app/context-types";
import { loadPendingMessageCards } from "@/chat/conversations/pending-cards";
import { resolveConversationConfiguration } from "@/chat/configuration/conversation";
import { indexEndedTurnEvents } from "@/chat/conversations/event-embedding";
import { configValueSchema } from "@/chat/configuration/types";
import type {
  ConfigValue,
  LocationConfigurationService,
} from "@/chat/configuration/types";
import {
  RetryableDeliveryError,
  type Delivery,
  type AgentRun,
} from "@/chat/agent/types";
import type { AgentRunResult } from "@/chat/services/turn-result";
import { finishedRunReply, runDispatchOutcome } from "@/chat/automation-result";
import {
  deliversFinalText,
  postsRunNotices,
} from "@/chat/conversations/kind-behavior";
import { getAssistantReplyText } from "@/chat/services/assistant-reply";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { AgentRunError, type ExecuteTurn } from "@/chat/runtime/turn-execution";
import {
  scheduleSessionCompletedPluginTasks,
  type SendPluginTask,
} from "@/chat/plugins/task-runner";
import {
  logException,
  setSpanAttributes,
  setTags,
  type LogContext,
} from "@/chat/logging";
import { withTurnSpan } from "@/chat/task-execution/turn-telemetry";
import type { TraceContext } from "@/chat/task-execution/state";
import {
  finalizeFailedTurnReplyWithEvent,
  getAgentTurnDiagnosticsAttributes,
  requireTurnFailureEventId,
} from "@/chat/services/turn-failure-response";
import { createTurnLifecycle } from "@/chat/conversations/turn-lifecycle";
import type { ConversationTurnFailureCode } from "@/chat/conversations/history";
import {
  recordTurnSummary,
  saveTurnCheckpoint,
} from "@/chat/task-execution/checkpoint";
import {
  createSlackWebApiAssistantStatusSession,
  type AssistantStatusSession,
  type AssistantStatusSpec,
} from "@/chat/slack/assistant-thread/status";
import { sendSlackReply } from "@/chat/slack/reply";
import { isUserActor, type Actor } from "@/chat/actor";
import { actorLogContext } from "@/chat/credentials/context";
import {
  startProcessingReactionForMessage,
  type ProcessingReaction,
} from "@/chat/providers/slack/processing-reaction";
import type { SlackMessageTs } from "@/chat/slack/timestamp";
import { buildAuthPauseResponse } from "@/chat/services/auth-pause-response";
import { getTurnRequestDeadline } from "@/chat/runtime/request-deadline";
import {
  CooperativeTurnYieldError,
  isCooperativeTurnYieldError,
  isTurnInputCommitLostError,
} from "@/chat/runtime/turn";
import { buildTurnErrorResponse } from "@/chat/services/turn-limit";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import { hydrateConversationMessages } from "@/chat/conversations/messages";
import { commitAcceptedReply } from "@/chat/conversations/projection";
import {
  getPersistedThreadState,
  persistThreadStateById,
} from "@/chat/runtime/thread-state";
import { getTurnUserMessage } from "@/chat/runtime/turn-user-message";
import {
  markConversationMessage,
  recordDeliveredAssistantMessage,
  turnHasReply,
} from "@/chat/services/conversation-memory";
import { persistWithRetry } from "@/chat/services/persist-retry";
import { isRetryableSlackPostError } from "@/chat/slack/errors";

/** Post a failure reply or status notice when the run's dispatch allows it. */
async function postRunNotice(
  resume: ResumeSlackTurnArgs,
  text: string,
): Promise<void> {
  if (!postsRunNotices(resume.run?.dispatch)) {
    return;
  }
  await sendSlackReply(resume.app, {
    channelId: resume.channelId,
    conversationId: resume.conversationId,
    replyAttribution: resume.run?.dispatch?.replyAttribution,
    text,
    threadTs: resume.threadTs,
  });
}

async function postRunNoticeBestEffort(
  resume: ResumeSlackTurnArgs,
  text: string,
): Promise<void> {
  try {
    await postRunNotice(resume, text);
  } catch {
    // Status notices do not decide whether the Turn succeeds.
  }
}

/** Create a read-only configuration service from persisted values. */
function createReadOnlyConfigService(
  rawValues: Record<string, unknown>,
): LocationConfigurationService {
  const values: Record<string, ConfigValue> = Object.fromEntries(
    Object.entries(rawValues).map(([key, value]) => [
      key,
      configValueSchema.parse(value),
    ]),
  );
  const entries = Object.entries(values).map(([key, value]) => ({
    key,
    value,
    scope: "location" as const,
    updatedAt: new Date().toISOString(),
  }));

  return {
    get: async (key) => entries.find((entry) => entry.key === key),
    set: async () => {
      throw new Error("Configuration is read-only for a resumed Run");
    },
    unset: async () => false,
    list: async ({ prefix } = {}) =>
      entries.filter((entry) => !prefix || entry.key.startsWith(prefix)),
    resolve: async (key) => values[key],
    resolveValues: async ({ keys, prefix } = {}) => {
      const filtered: Record<string, ConfigValue> = {};
      for (const [key, value] of Object.entries(values)) {
        if (prefix && !key.startsWith(prefix)) continue;
        if (keys && !keys.includes(key)) continue;
        filtered[key] = value;
      }
      return filtered;
    },
  };
}

interface ResumeSlackTurnArgs {
  app: AppContext;
  messageText: string;
  conversationId: string;
  turnId: string;
  /** Trace of the first slice of the Turn. */
  traceContext?: TraceContext;
  /** Active durable execution slice being resumed. */
  sliceId?: number;
  channelId: string;
  threadTs?: string;
  messageTs?: SlackMessageTs;
  /** Saved Run fields. `beforeStart` may supply them after stale-work checks. */
  run?: ResumeRun;
  initialText?: string;
  initialStatus?: AssistantStatusSpec;
  executeTurn: ExecuteTurn;
  inputMessageIds?: string[];
  /** Sends the plugin tasks of the Turn when it completes. */
  sendPluginTask: SendPluginTask;
  commitResult?: (result: AgentRunResult) => Promise<void>;
  onFailure?: (error: unknown) => Promise<void>;
  onAuthPause?: (pause: { providerDisplayName: string }) => Promise<void>;
  onSuspend?: (resumeVersion: number) => Promise<void>;
  /** Close durable Turn state after `run.signal` stops the Run. */
  onStop?: () => Promise<void>;
  onPostDeliveryCommitFailure?: (error: unknown) => Promise<void>;
  beforeStart?: () => Promise<ResumePreparedTurn | false | void>;
}

// Resume input carries the instruction text separately from the saved Run.
type ResumeRun = Omit<
  AgentRun,
  "conversationId" | "turnId" | "runId" | "instruction" | "delivery"
> & {
  instruction?: Omit<AgentRun["instruction"], "text">;
};

interface ResumePreparedTurn {
  messageText: string;
  /** Active durable execution slice being resumed. */
  sliceId?: number;
  messageTs?: SlackMessageTs;
  inputMessageIds?: string[];
  initialStatus?: AssistantStatusSpec;
  run: ResumeRun;
  commitResult?: (result: AgentRunResult) => Promise<void>;
  onFailure?: (error: unknown) => Promise<void>;
  onAuthPause?: (pause: { providerDisplayName: string }) => Promise<void>;
  onSuspend?: (resumeVersion: number) => Promise<void>;
  /** Close durable Turn state after `run.signal` stops the Run. */
  onStop?: () => Promise<void>;
  onPostDeliveryCommitFailure?: (error: unknown) => Promise<void>;
}

function getResumeLogContext(args: ResumeSlackTurnArgs): LogContext {
  return {
    conversationId: args.conversationId,
    messageConversationId: args.conversationId,
    ...actorLogContext(args.run?.actor, args.run?.credentialContext),
    destinationName: args.channelId,
    assistantUserName: args.app.config.bot.userName,
    modelId: args.app.config.bot.modelId,
  };
}

type ResumeFailure = {
  error: unknown;
  eventName: "slack.resume.turn.failed" | "slack.resume.pause_handler.failed";
  failureCode: ConversationTurnFailureCode;
  resume: ResumeSlackTurnArgs;
};

async function handleResumeFailure(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: ResumeFailure,
): Promise<void> {
  try {
    await failResumedTurn(app, args);
  } finally {
    // Index even when the failure notice or a state write throws.
    await indexEndedTurnEvents(app, {
      conversationId: args.resume.conversationId,
      turnId: args.resume.turnId,
    });
  }
}

async function failResumedTurn(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: ResumeFailure,
): Promise<void> {
  const turnLifecycle = createTurnLifecycle(app);
  const capturedEventId = logException(args.error, args.eventName);
  const eventId = requireTurnFailureEventId(capturedEventId, args.eventName);
  let failureStatePersistError: unknown;
  try {
    await args.resume.onFailure?.(args.error);
  } catch (persistError) {
    const persistEventId = logException(
      persistError,
      "slack.resume.failure_state_persist.failed",
      { "app.error.original_event_id": eventId },
    );
    try {
      await turnLifecycle.fail({
        conversationId: args.resume.conversationId,
        turnId: args.resume.turnId,
        createdAtMs: Date.now(),
        failureCode: "persistence_failed",
        ...(persistEventId ? { eventId: persistEventId } : undefined),
      });
    } catch (lifecycleError) {
      logException(
        lifecycleError,
        "slack.resume.failure_lifecycle_persist.failed",
        { "app.error.original_event_id": eventId },
      );
    }
    failureStatePersistError = persistError;
  }
  try {
    await postRunNotice(
      args.resume,
      buildTurnErrorResponse(app, args.error, eventId),
    );
  } catch (deliveryError) {
    const deliveryEventId = logException(
      deliveryError,
      "slack.resume.failure_delivery.failed",
      { "app.error.original_event_id": eventId },
    );
    try {
      await turnLifecycle.fail({
        conversationId: args.resume.conversationId,
        turnId: args.resume.turnId,
        createdAtMs: Date.now(),
        failureCode: "delivery_failed",
        ...(deliveryEventId ? { eventId: deliveryEventId } : undefined),
      });
    } catch (lifecycleError) {
      logException(
        lifecycleError,
        "slack.resume.failure_lifecycle_persist.failed",
        { "app.error.original_event_id": eventId },
      );
    }
    throw deliveryError;
  }
  if (failureStatePersistError) {
    throw failureStatePersistError;
  }
  await turnLifecycle.fail({
    conversationId: args.resume.conversationId,
    turnId: args.resume.turnId,
    createdAtMs: Date.now(),
    failureCode: args.failureCode,
    eventId,
  });
}

/** Record a stopped resume as a cancelled Turn without a visible reply. */
async function completeStoppedResume(
  resume: ResumeSlackTurnArgs,
): Promise<void> {
  await resume.onStop?.();
  await createTurnLifecycle(resume.app).complete({
    conversationId: resume.conversationId,
    createdAtMs: Date.now(),
    outcome: "cancelled",
    turnId: resume.turnId,
  });
  await indexEndedTurnEvents(resume.app, {
    conversationId: resume.conversationId,
    turnId: resume.turnId,
  });
}

function buildResumedRun(
  args: ResumeSlackTurnArgs,
  statusSession: AssistantStatusSession,
  delivery: Delivery,
): AgentRun {
  const savedRun = args.run;
  if (!savedRun) {
    throw new TypeError("Slack resume requires a saved Run");
  }
  if (!savedRun.source) {
    throw new TypeError("Slack resume requires a Run Source");
  }
  const source = savedRun.source;
  if (savedRun.destination.platform !== "slack") {
    throw new TypeError("Slack resume requires a Slack Destination");
  }
  const requestDeadline = getTurnRequestDeadline();
  const threadId = args.conversationId;
  const persistedLocationConfiguration =
    savedRun.environment?.locationConfiguration ??
    (savedRun.environment?.configuration
      ? createReadOnlyConfigService(savedRun.environment.configuration)
      : undefined);
  const priorOnEvent = savedRun.onEvent;

  return {
    ...savedRun,
    conversationId: args.conversationId,
    turnId: args.turnId,
    instruction: {
      ...(savedRun.instruction ?? { text: args.messageText }),
      text: args.messageText,
    },
    source:
      source.kind === "slack"
        ? {
            ...source,
            channelId: args.channelId,
            ...(args.threadTs ? { threadTs: args.threadTs } : undefined),
          }
        : source,
    deadlineAtMs: savedRun.deadlineAtMs ?? requestDeadline?.deadlineAtMs,
    environment: {
      ...savedRun.environment,
      locationConfiguration: persistedLocationConfiguration,
    },
    onEvent: async (event) => {
      if (event.type === "status") {
        statusSession.update({ text: event.text });
      }
      await priorOnEvent?.(event);
    },
    ...(deliversFinalText(savedRun.dispatch) ? { delivery } : undefined),
    durability: {
      ...savedRun.durability,
      onSandboxRefChanged: async (sandboxRef) => {
        await persistThreadStateById(args.app, threadId, {
          sandboxRef,
        });
        await savedRun.durability?.onSandboxRefChanged?.(sandboxRef);
      },
    },
  };
}

/**
 * Resume a paused Slack Turn.
 *
 * The caller must hold the conversation work lease. This function does not
 * acquire another execution lock. A started resume owns its completion work.
 * Returns false only when `beforeStart` proves the resume is stale before
 * generation begins.
 */
export async function resumeSlackTurn(
  args: ResumeSlackTurnArgs,
): Promise<boolean> {
  return await withTurnSpan(
    getResumeLogContext(args),
    args.traceContext && { traceContexts: [args.traceContext] },
    () => resumeSlackTurnInContext(args),
  );
}

async function resumeSlackTurnInContext(
  args: ResumeSlackTurnArgs,
): Promise<boolean> {
  const status = createSlackWebApiAssistantStatusSession(args.app, {
    channelId: args.channelId,
    threadTs: args.threadTs,
    loadingMessages: args.app.config.bot.loadingMessages,
  });
  let processingReaction: ProcessingReaction | undefined;
  let deferredAuthInfo:
    | {
        providerDisplayName: string;
        actorId: string | undefined;
        requestText?: string;
      }
    | undefined;
  let deferredPauseHandler: (() => Promise<void>) | undefined;
  let deferredFailureHandler: (() => Promise<void>) | undefined;
  let stopped = false;
  let runResultHandled = false;
  let acceptedReply: { slackTs?: string } | undefined;
  let shouldScheduleCompletedPluginTasks = false;
  let postDeliveryCommitError: unknown;
  const turnLifecycle = createTurnLifecycle(args.app);
  let failureCode: ConversationTurnFailureCode = "agent_run_failed";
  let runArgs = args;
  try {
    const preparedArgs = await args.beforeStart?.();
    if (preparedArgs === false) {
      return false;
    }
    if (preparedArgs) {
      runArgs = { ...args, ...preparedArgs };
    }
    setTags(getResumeLogContext(runArgs));

    const savedRun = runArgs.run;
    if (!savedRun) {
      throw new Error("Resumed Turn requires a saved Run");
    }
    const credentialContext = savedRun.credentialContext;
    if (!credentialContext) {
      throw new Error("Resumed Run requires a credential context");
    }
    const routingActor = savedRun.actor;
    let resumeActor: Actor;
    if ("type" in credentialContext.actor) {
      if (
        !isUserActor(routingActor) ||
        credentialContext.actor.userId !== routingActor.userId
      ) {
        throw new Error("Resumed Run credential actor must match its Actor");
      }
      resumeActor = routingActor;
    } else {
      if (
        routingActor &&
        (routingActor.platform !== "system" ||
          routingActor.name !== credentialContext.actor.name)
      ) {
        throw new Error(
          "Resumed Run system credential actor must match its Actor",
        );
      }
      resumeActor = credentialContext.actor;
    }

    if (runArgs.messageTs) {
      processingReaction = await startProcessingReactionForMessage(args.app, {
        channelId: runArgs.channelId,
        timestamp: runArgs.messageTs,
      });
    }
    if (runArgs.initialText) {
      await postRunNoticeBestEffort(runArgs, runArgs.initialText);
    }
    status.update(runArgs.initialStatus);

    const conversationId = runArgs.conversationId;
    const visibleConversationId = args.conversationId;
    const sessionId = runArgs.turnId;
    let deliveryConversation:
      | ReturnType<typeof coerceThreadConversationState>
      | undefined;
    /** Load the resumed conversation once for ordered delivery recording. */
    const getDeliveryConversation = async () => {
      if (deliveryConversation) {
        const userMessageId = getTurnUserMessage(
          deliveryConversation,
          sessionId,
        )?.id;
        return {
          conversation: deliveryConversation,
          sessionId,
          ...(userMessageId ? { userMessageId } : undefined),
        };
      }
      const persistedState = await getPersistedThreadState(
        args.app,
        visibleConversationId,
      );
      const conversation = coerceThreadConversationState(persistedState);
      await hydrateConversationMessages(args.app, {
        conversation,
        conversationId,
      });
      deliveryConversation = conversation;
      const userMessageId = getTurnUserMessage(conversation, sessionId)?.id;
      return {
        conversation,
        sessionId,
        ...(userMessageId ? { userMessageId } : undefined),
      };
    };
    /** Post and record one completed assistant message for the resumed turn. */
    const deliverAssistantMessage = async (
      reply: AssistantMessage | string,
    ): Promise<void> => {
      const message = typeof reply === "string" ? undefined : reply;
      const text =
        typeof reply === "string" ? reply : getAssistantReplyText(reply);
      if (!text?.trim()) {
        return;
      }
      failureCode = "delivery_failed";
      const cards = await loadPendingMessageCards(args.app, conversationId);
      const deliveryState = await getDeliveryConversation();
      // Plugin reply formatting reads the configuration that the Run did.
      const configuration = await resolveConversationConfiguration(args.app, {
        configuration: savedRun.environment?.configuration,
        conversationId,
        locationConfiguration: savedRun.environment?.locationConfiguration,
      });
      const replyTeamId =
        savedRun.destination.platform === "slack"
          ? savedRun.destination.teamId
          : undefined;
      let slackMessageTs: string[] = [];
      try {
        const outcomes = runArgs.run?.dispatch?.outcomes;
        if (outcomes) {
          for (const outcome of outcomes) {
            slackMessageTs.push(
              // oxlint-disable-next-line no-await-in-loop -- Post to one destination at a time, so a failed post stops the rest.
              ...(await sendSlackReply(args.app, {
                cards,
                channelId: outcome.destination.channelId,
                formatting: {
                  configuration,
                  teamId: outcome.destination.teamId,
                },
                conversationId: runArgs.conversationId,
                replyAttribution: runArgs.run?.dispatch?.replyAttribution,
                text,
                threadTs: outcome.destination.threadTs,
              })),
            );
          }
        } else {
          slackMessageTs = await sendSlackReply(args.app, {
            cards,
            channelId: runArgs.channelId,
            ...(replyTeamId
              ? { formatting: { configuration, teamId: replyTeamId } }
              : undefined),
            conversationId: runArgs.conversationId,
            replyAttribution: runArgs.run?.dispatch?.replyAttribution,
            text,
            threadTs: runArgs.threadTs,
          });
        }
      } catch (error) {
        if (isRetryableSlackPostError(error)) {
          throw new RetryableDeliveryError(error);
        }
        throw error;
      }
      const messageTs = slackMessageTs.at(-1);
      acceptedReply = { slackTs: messageTs };
      const recordedMessageId = recordDeliveredAssistantMessage({
        assistantName: args.app.config.bot.userName,
        cards,
        conversation: deliveryState.conversation,
        sessionId: deliveryState.sessionId,
        source: "slack",
        text,
        userMessageId: deliveryState.userMessageId,
      });
      if (messageTs) {
        markConversationMessage(deliveryState.conversation, recordedMessageId, {
          slackTs: messageTs,
        });
      }
      try {
        const destination = runArgs.run?.destination;
        const providerConversationIds = runArgs.threadTs
          ? [runArgs.threadTs]
          : slackMessageTs;
        await persistWithRetry(() =>
          commitAcceptedReply(args.app, {
            ...(message ? { agentMessage: message } : undefined),
            conversation: deliveryState.conversation,
            conversationMessageId: recordedMessageId,
            conversationId,
            ...(runArgs.run?.dispatch &&
            destination?.platform === "slack" &&
            providerConversationIds.length > 0
              ? {
                  providerConversationBindings: providerConversationIds.map(
                    (providerConversationId) => ({
                      provider: "slack",
                      providerDestinationId: destination.channelId,
                      providerTenantId: destination.teamId,
                      providerConversationId,
                    }),
                  ),
                }
              : undefined),
          }),
        );
      } catch (error) {
        logException(
          error,
          "slack.resume.assistant_message_post_delivery_persist.failed",
        );
      }
      const dispatchId = savedRun.dispatch?.id;
      if (messageTs && dispatchId) {
        try {
          await persistWithRetry(() =>
            recordTurnSummary(args.app, {
              conversationId: runArgs.conversationId,
              destination: savedRun.destination,
              dispatchId,
              resultMessageId: messageTs,
              turnId: runArgs.turnId,
              sliceId: runArgs.sliceId ?? 1,
              source: savedRun.source,
              state: "running",
              surface: savedRun.surface ?? "slack",
            }),
          );
        } catch (error) {
          logException(error, "agent.turn.delivery_receipt_persist.failed");
        }
      }
      failureCode = "agent_run_failed";
    };
    const deliveryState = await getDeliveryConversation();
    // An earlier Run of this Turn may have delivered the reply already.
    acceptedReply = turnHasReply(deliveryState.conversation, sessionId)
      ? {}
      : undefined;
    const run = buildResumedRun(runArgs, status, deliverAssistantMessage);
    if (runArgs.inputMessageIds?.length) {
      await turnLifecycle.start({
        conversationId: runArgs.conversationId,
        turnId: runArgs.turnId,
        createdAtMs: Date.now(),
        inputMessageIds: [...new Set(runArgs.inputMessageIds)],
        surface: "slack",
      });
    }
    const outcome = await runArgs.executeTurn(run, async (result) => {
      run.signal?.throwIfAborted();
      const finalized = finalizeFailedTurnReplyWithEvent(args.app, {
        reply: result,
      });
      const reply = finalized.reply;
      setSpanAttributes(getAgentTurnDiagnosticsAttributes(reply));
      const dispatchResult = runDispatchOutcome(reply);
      const dispatchErrorMessage = run.dispatch
        ? dispatchResult.errorMessage
        : undefined;
      const replyText = finishedRunReply(reply, run.dispatch);
      if (replyText !== undefined) {
        await deliverAssistantMessage(replyText);
      }
      runResultHandled = true;

      await status.clear();
      // Save the completed Turn only after delivery. A remaining write
      // failure must reach this provider instead of completing durable work.
      if (reply.piMessages?.length) {
        await saveTurnCheckpoint(args.app, {
          mode: "completed",
          conversationId: runArgs.conversationId,
          turnId: runArgs.turnId,
          messages: reply.piMessages,
          durationMs: reply.diagnostics.durationMs,
          usage: reply.diagnostics.usage,
          destination: run.destination,
          dispatchId: run.dispatch?.id,
          dispatchOutcome: dispatchResult.outcome,
          ...(dispatchErrorMessage
            ? { errorMessage: dispatchErrorMessage }
            : undefined),
          ...(acceptedReply?.slackTs
            ? { resultMessageId: acceptedReply.slackTs }
            : undefined),
          source: run.source,
          actor: resumeActor,
          surface: run.surface ?? "slack",
          sliceId: runArgs.sliceId,
        });
      } else if (run.dispatch?.id) {
        await recordTurnSummary(args.app, {
          conversationId: runArgs.conversationId,
          destination: run.destination,
          dispatchId: run.dispatch?.id,
          dispatchOutcome: dispatchResult.outcome,
          ...(acceptedReply?.slackTs
            ? { resultMessageId: acceptedReply.slackTs }
            : undefined),
          turnId: runArgs.turnId,
          sliceId: runArgs.sliceId ?? 1,
          source: run.source,
          state:
            reply.diagnostics.outcome === "success" ? "completed" : "failed",
          surface: run.surface ?? "slack",
        });
      }
      await runArgs.commitResult?.(reply);
      if (reply.diagnostics.outcome === "success") {
        shouldScheduleCompletedPluginTasks = true;
        return {
          outcome: acceptedReply ? "success" : "no_reply",
        };
      }

      return {
        outcome: "failed",
        failureCode: "model_execution_failed",
        ...(finalized.eventId ? { eventId: finalized.eventId } : undefined),
        ...(finalized.failureReason
          ? { failureReason: finalized.failureReason }
          : undefined),
      };
    });
    if (outcome.status !== "completed") {
      // Finish reaction cleanup before running pause or failure handlers.
      await status.clear();
      const onAuthPause = runArgs.onAuthPause;
      const onSuspend = runArgs.onSuspend;
      if (run.signal?.aborted) {
        stopped = true;
      } else if (outcome.status === "awaiting_auth" && onAuthPause) {
        deferredAuthInfo = {
          providerDisplayName: outcome.providerDisplayName,
          actorId: isUserActor(resumeActor) ? resumeActor.userId : undefined,
          ...(outcome.requestText
            ? { requestText: outcome.requestText }
            : undefined),
        };
        deferredPauseHandler = async () => {
          await onAuthPause({
            providerDisplayName: outcome.providerDisplayName,
          });
        };
      } else if (outcome.status === "suspended") {
        // Queue continue already owns the lease. After a hard timeout, return
        // the lease so the next wake starts with a full request budget.
        if (
          outcome.reason === "timeout" ||
          savedRun.durability?.shouldYield?.()
        ) {
          throw new CooperativeTurnYieldError();
        }
        if (onSuspend) {
          deferredPauseHandler = async () => {
            await onSuspend(outcome.resumeVersion);
          };
        } else {
          deferredFailureHandler = async () => {
            await handleResumeFailure(args.app, {
              error: new Error("Resumed Run ended suspended without onSuspend"),
              eventName: "slack.resume.turn.failed",
              failureCode: "agent_run_failed",
              resume: runArgs,
            });
          };
        }
      } else {
        deferredFailureHandler = async () => {
          await handleResumeFailure(args.app, {
            error: new Error(
              `Resumed Run ended ${outcome.status} without its required callback`,
            ),
            eventName: "slack.resume.turn.failed",
            failureCode: "agent_run_failed",
            resume: runArgs,
          });
        };
      }
    }
    if (shouldScheduleCompletedPluginTasks) {
      try {
        const params = {
          conversationId: runArgs.conversationId,
          sessionId: runArgs.turnId,
        };
        await scheduleSessionCompletedPluginTasks(
          args.app,
          params,
          runArgs.sendPluginTask,
        );
      } catch (scheduleError) {
        logException(
          scheduleError,
          "plugin.session.completed_task_schedule.failed",
        );
      }
    } else if (outcome.status === "completed") {
      await indexEndedTurnEvents(args.app, {
        conversationId: runArgs.conversationId,
        turnId: runArgs.turnId,
      });
    }
  } catch (error) {
    await status.clear();

    const runError = error instanceof AgentRunError ? error.cause : error;

    // Lease owner must requeue after a hard timeout park. Do not convert this
    // into a user-visible resume failure.
    if (isCooperativeTurnYieldError(runError)) {
      throw runError;
    }
    // Another worker holds the Lease and owns this Turn's outcome.
    if (isTurnInputCommitLostError(runError)) {
      throw runError;
    }

    if (!runResultHandled && runArgs.run?.signal?.aborted) {
      // A stop is not a failure. Close the Turn without a visible notice.
      stopped = true;
    } else if (runResultHandled) {
      postDeliveryCommitError = error;
      try {
        await runArgs.onPostDeliveryCommitFailure?.(error);
      } catch (terminalizeError) {
        logException(
          terminalizeError,
          "slack.resume.post_delivery_terminalize.failed",
        );
      }
    } else {
      deferredFailureHandler = async () => {
        await handleResumeFailure(args.app, {
          error: runError,
          eventName: "slack.resume.turn.failed",
          failureCode,
          resume: runArgs,
        });
      };
    }
  } finally {
    if (runResultHandled) {
      await processingReaction?.complete();
    } else {
      await processingReaction?.stop();
    }
  }

  if (postDeliveryCommitError) {
    const eventId = logException(
      postDeliveryCommitError,
      "slack.resume.success_handler.failed",
    );
    await turnLifecycle.fail({
      conversationId: runArgs.conversationId,
      turnId: runArgs.turnId,
      createdAtMs: Date.now(),
      failureCode: "persistence_failed",
      ...(eventId ? { eventId } : undefined),
    });
    await indexEndedTurnEvents(args.app, {
      conversationId: runArgs.conversationId,
      turnId: runArgs.turnId,
    });
    throw postDeliveryCommitError;
  }

  if (stopped) {
    await completeStoppedResume(runArgs);
    return true;
  }

  if (deferredPauseHandler) {
    try {
      await deferredPauseHandler();
      if (deferredAuthInfo) {
        await postRunNoticeBestEffort(
          runArgs,
          buildAuthPauseResponse(
            deferredAuthInfo.actorId,
            deferredAuthInfo.providerDisplayName,
            deferredAuthInfo.requestText,
          ),
        );
        await indexEndedTurnEvents(args.app, {
          conversationId: runArgs.conversationId,
          turnId: runArgs.turnId,
        });
      }
      return true;
    } catch (pauseError) {
      await handleResumeFailure(args.app, {
        error: pauseError,
        eventName: "slack.resume.pause_handler.failed",
        failureCode: "persistence_failed",
        resume: runArgs,
      });
      return true;
    }
  }

  if (deferredFailureHandler) {
    await deferredFailureHandler();
  }

  return true;
}
