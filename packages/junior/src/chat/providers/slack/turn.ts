/**
 * Add Slack behavior around one Turn.
 *
 * This module owns Slack status, delivery, and state.
 * It calls `executeTurn` to run and finish the Turn.
 */
import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/chat/fan-out";
import { isConversationDeliveryPaused } from "@/chat/conversations/delivery-pause";
import { loadPendingMessageCards } from "@/chat/conversations/pending-cards";
import { indexEndedTurnEvents } from "@/chat/conversations/event-embedding";
import type { Message, Thread } from "chat";
import type { SlackAdapter } from "@chat-adapter/slack";
import { createSlackSource, type Destination } from "@sentry/junior-plugin-api";
import { getMessageTimestamp } from "@/chat/slack/message/identity";
import { readSlackActionToken } from "@/chat/slack/action-token";
import {
  logException,
  getActiveTraceId,
  logInfo,
  logWarn,
  setSentryUser,
  setSpanAttributes,
  setTags,
  withSpan,
} from "@/chat/logging";
import { resolveSlackReplyTarget, sendSlackReply } from "@/chat/slack/reply";
import {
  getSlackErrorObservabilityAttributes,
  isRetryableSlackPostError,
} from "@/chat/slack/errors";
import { getMessageInboxItemChange } from "@/chat/inbox-items/message-change";
import {
  loadInboxItemInput,
  savedInputInstruction,
} from "@/chat/inbox-items/prompt-input";
import {
  buildSteeringPiMessage,
  withoutSavedSteeringMessages,
} from "@/chat/agent/prompt";
import {
  RetryableDeliveryError,
  type AgentRun,
  type AgentSteeringMessage,
} from "@/chat/agent/types";
import { AgentRunError, type ExecuteTurn } from "@/chat/runtime/turn-execution";
import {
  credentialContextForActor,
  type CredentialContext,
} from "@/chat/credentials/context";
import { shouldEmitDevAgentTrace } from "@/chat/runtime/dev-agent-trace";
import {
  getAssistantThreadContext,
  getChannelId,
  getMessageTs,
  getThreadId,
  getThreadTs,
  getRunId,
  stripLeadingBotMention,
} from "@/chat/runtime/thread-context";
import { stripLeadingSteeringOverride } from "@/chat/slack/message-control";
import {
  parseContent,
  replaceTopLevelText,
} from "@/chat/slack/message/content";
import {
  persistThreadRuntimeState,
  persistThreadStateById,
} from "@/chat/runtime/thread-state";
import { buildDeliveredTurnStatePatch } from "@/chat/runtime/delivered-turn-state";
import { getTurnRequestDeadline } from "@/chat/runtime/request-deadline";
import { completeAuthPauseTurn } from "@/chat/runtime/auth-pause-state";
import type { PreparedTurnState } from "@/chat/runtime/turn-preparation";
import {
  type PrepareTurnStateInput,
  type QueuedTurnMessage,
  type TurnMessageText,
  type TurnToolInvocation,
} from "@/chat/runtime/turn-input";
import {
  latestConversationMessageSeq,
  markConversationMessage,
  normalizeConversationText,
  recordDeliveredAssistantMessage,
  upsertConversationMessage,
} from "@/chat/services/conversation-memory";
import {
  canReadImages,
  countPotentialImageAttachments,
  hasPotentialImageAttachment,
} from "@/chat/slack/vision-context";
import { createSlackAdapterAssistantStatusSession } from "@/chat/slack/assistant-thread/status";
import { resolveConversationTitle } from "@/chat/services/conversation-title";
import { maybeSyncAssistantTitle } from "@/chat/slack/assistant-thread/title";
import {
  conversationVisibilityFromSlackChannelType,
  resolveSlackChannelTypeFromMessage,
  resolveSlackConversationContext,
} from "@/chat/slack/conversation-context";
import { saveSlackActorAvatar } from "@/chat/slack/avatar";
import { lookupSlackUser } from "@/chat/slack/user";
import { parseActorUserId, type Actor } from "@/chat/actor";
import { ensureSlackMessageActorIdentity } from "@/chat/services/message-actor-identity";
import type { PausedTurns } from "@/chat/task-execution/turn-wake";
import {
  ConversationTurnBoundaryError,
  CooperativeTurnYieldError,
  getConversationTurnBoundaryError,
  isTurnInputCommitLostError,
  TurnInputDeferredError,
} from "@/chat/runtime/turn";
import { buildDeterministicTurnId } from "@/chat/runtime/turn";
import { buildDeterministicAssistantMessageId } from "@/chat/state/turn-id";
import type { ConversationTurnFailureReason } from "@/chat/conversations/history";
import { markTurnClosed, markTurnFailed } from "@/chat/runtime/turn";
import { startActiveTurn } from "@/chat/runtime/turn";
import {
  finalizeFailedTurnReplyWithEvent,
  getAgentTurnDiagnosticsAttributes,
} from "@/chat/services/turn-failure-response";
import { buildAuthPauseResponse } from "@/chat/services/auth-pause-response";
import { recordFinishedTurnForAutomatedLimit } from "@/chat/services/automated-turn-limit";
import { holdAtAutomatedTurnLimit } from "@/chat/conversations/automated-turn-limit";
import { postAutomatedTurnLimitNotice } from "@/chat/slack/automated-turn-limit-notice";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
import { PluginCredentialFailureError } from "@/chat/services/plugin-auth-orchestration";
import { maybeApplyProviderDefaultConfigRequest } from "@/chat/services/provider-default-config";
import type { PiMessage } from "@/chat/pi/messages";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import { getAssistantReplyText } from "@/chat/services/assistant-reply";
import {
  abandonTurnRecord,
  failTurnRecord,
  getTurnRecord,
  recordTurnSummary,
  saveTurnCheckpoint,
} from "@/chat/task-execution/checkpoint";
import { resolveDestinationVisibility } from "@/chat/conversations/destination-visibility";
import {
  commitAcceptedReply,
  loadConversationProjection,
} from "@/chat/conversations/projection";
import { persistWithRetry } from "@/chat/services/persist-retry";
import { trimTrailingAssistantMessages } from "@/chat/pi/transcript";
import { requireSlackDestination, sameDestination } from "@/chat/destination";
import { persistConversationMessages } from "@/chat/conversations/messages";
import { toConversationMessage } from "@/chat/runtime/conversation-message";
import { createTurnLifecycle } from "@/chat/conversations/turn-lifecycle";
import { buildTurnThreadContext } from "@/chat/slack/thread-context";
import { withHeldInput } from "@/chat/conversations/held-input";
import {
  scheduleSessionCompletedPluginTasks,
  type SendPluginTask,
} from "@/chat/plugins/task-runner";
import type { AgentRunResult } from "@/chat/services/turn-result";
import { finishedRunReply, runDispatchOutcome } from "@/chat/automation-result";
import {
  deliversFinalText,
  postsRunNotices,
} from "@/chat/conversations/kind-behavior";
import type {
  DispatchTurnContext,
  DispatchTurnResult,
} from "@/chat/agent-dispatch/types";
import {
  collectAttachments,
  inboundMessageActor,
  inboundMessageProvenance,
  saveSteeringMessages,
} from "@/chat/providers/slack/input";
import { resolveSlackChannelFacts } from "@/chat/slack/channel-facts";

/**
 * Persist post-delivery Redis scratch with a short retry after durable SQL
 * completion has succeeded.
 */
async function persistThreadRuntimeStateWithRetry(
  app: Pick<AppContext, "state">,
  conversationId: string,
  patch: Parameters<typeof persistThreadRuntimeState>[2],
): Promise<void> {
  await persistWithRetry(() =>
    persistThreadRuntimeState(app, conversationId, patch),
  );
}

interface LoadedPiMessagesForTurn {
  piMessages?: PiMessage[];
  /** Event seq of each loaded message. */
  seqs: readonly number[];
}

/**
 * Resolve the Pi history for this Slack turn from the most precise durable
 * boundary available: active turn record first, then the projection. The
 * agent compacts it before its first model request.
 * Both are SQL-backed; there is no thread-state fallback.
 */
async function loadPiMessagesForTurn(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    conversationId?: string;
    activeTurnId?: string | undefined;
  },
): Promise<LoadedPiMessagesForTurn> {
  if (!args.conversationId) {
    return { seqs: [] };
  }

  if (args.activeTurnId) {
    const sessionRecord = await getTurnRecord(
      app,
      args.conversationId,
      args.activeTurnId,
    );
    if (sessionRecord?.piMessages.length) {
      const piMessages = trimTrailingAssistantMessages(
        sessionRecord.piMessages,
      );
      return {
        piMessages,
        seqs: sessionRecord.piMessageSeqs.slice(0, piMessages.length),
      };
    }
  }

  const projection = await loadConversationProjection(app, {
    conversationId: args.conversationId,
  });
  if (projection.messages.length > 0) {
    return { piMessages: projection.messages, seqs: projection.seqs };
  }

  return { seqs: [] };
}

interface SlackTurnDeps {
  app: AppContext;
  /** Keeps background work, such as title projection, alive after the turn. */
  waitUntil?: ((task: Promise<unknown>) => void) | undefined;
  executeTurn: ExecuteTurn;
  getSlackAdapter: () => SlackAdapter;
  pausedTurns: PausedTurns;
  resolveUserAttachments: (
    attachments: Message["attachments"] | undefined,
    context: {
      conversationId?: string;
      threadId?: string | undefined;
      actorId?: string | undefined;
      channelId?: string | undefined;
      runId?: string | undefined;
      conversation?: PreparedTurnState["conversation"];
      messageTs?: string | undefined;
    },
  ) => Promise<
    Array<{
      data?: Buffer;
      mediaType: string;
      filename?: string;
      promptText?: string;
    }>
  >;
  prepareTurnState: (args: PrepareTurnStateInput) => Promise<PreparedTurnState>;
  sendPluginTask: SendPluginTask;
}

/** Build the Slack caller that prepares input and delivers output for a Turn. */
export function createSlackTurn(deps: SlackTurnDeps) {
  const turnLifecycle = createTurnLifecycle(deps.app);
  const { bot } = deps.app.config;

  return async function executeSlackTurn(
    thread: Thread,
    message: Message,
    options: {
      beforeFirstResponsePost?: () => Promise<void>;
      conversationId: string;
      destination: Destination;
      explicitMention?: boolean;
      ack?: () => Promise<void>;
      onToolInvocation?: (invocation: TurnToolInvocation) => void;
      onTurnCompleted?: () => Promise<void>;
      onTurnDeliveryAccepted?: (messageId?: string) => void;
      onTurnOutcome?: (result: DispatchTurnResult) => void;
      onTurnStatePersisted?: () => Promise<void>;
      preparedState?: PreparedTurnState;
      queuedMessages?: QueuedTurnMessage[];
      execution?: DispatchTurnContext;
      skipBackfill?: boolean;
      stopSignal?: AbortSignal;
      drainSteeringMessages?: (
        accept: (messages: QueuedTurnMessage[]) => Promise<void>,
        context?: { conversationContext?: string | undefined },
      ) => Promise<QueuedTurnMessage[]>;
      shouldYield?: () => boolean;
      checkIn?: () => Promise<boolean>;
    },
  ) {
    if (message.author.isMe) {
      return;
    }

    const threadId = getThreadId(thread, message);
    const channelId = getChannelId(thread, message);
    const channelFacts = options.execution
      ? { channelType: resolveSlackChannelTypeFromMessage(message) }
      : await resolveSlackChannelFacts(deps.app, message, channelId);
    const channelName = channelFacts.name;
    const slackChannelType = channelFacts.channelType;
    const destination = requireSlackDestination(
      options.destination,
      "Slack reply execution",
    );
    const slackConversation = resolveSlackConversationContext({
      botUserId: deps.getSlackAdapter().botUserId,
      channelId,
      channelName,
      channelTopic: channelFacts.topic,
      channelDescription: channelFacts.description,
      channelType: slackChannelType,
    });
    // Persist only the live Slack signal. It refreshes the Destination row that
    // every Conversation in the channel shares. Dispatch messages carry no
    // channel type, so their stale saved visibility never reaches that row.
    const destinationVisibility =
      conversationVisibilityFromSlackChannelType(slackChannelType);
    const assistantThreadContext = getAssistantThreadContext(message);
    const threadTs = getThreadTs(message);
    const messageTs = getMessageTs(message);
    const teamId = destination.teamId;
    const source =
      options.execution?.source ??
      createSlackSource({
        channelId: channelId ?? destination.channelId,
        messageTs,
        teamId,
        threadTs,
        visibility:
          (await resolveDestinationVisibility(deps.app, {
            destination,
            visibility: destinationVisibility,
          })) ?? "private",
      });
    const replyTarget = resolveSlackReplyTarget({ destination, source });
    const slackActionToken = readSlackActionToken(message);
    const runId = options.execution?.dispatch?.id ?? getRunId(thread, message);
    const { conversationId } = options;

    await withSpan(
      "chat.reply",
      "chat.reply",
      {
        conversationId,
        messageConversationId: threadId,
        userId: message.author.userId,
        destinationName: channelId,
        runId,
        assistantUserName: bot.userName,
        modelId: bot.modelId,
      },
      async () => {
        // Save Location and visibility before the agent reads the Conversation.
        await deps.app.stores.conversations.recordActivity({
          activityAtMs: message.metadata.dateSent.getTime(),
          channelName,
          conversationId,
          destination,
          sessionSource: source,
          source: "slack",
          visibility: destinationVisibility,
        });
        const content = parseContent(message);
        const strippedUserText = stripLeadingBotMention(
          stripLeadingSteeringOverride(content.topLevelText),
          {
            botUserId: deps.getSlackAdapter().botUserId,
            botUserName: bot.userName,
            stripLeadingSlackMentionToken:
              options.explicitMention || Boolean(message.isMention),
          },
        );
        const currentText: TurnMessageText = {
          rawText: content.text,
          userText: replaceTopLevelText(content, strippedUserText),
        };
        await mapBounded(options.queuedMessages ?? [], (queued) =>
          ensureSlackMessageActorIdentity(
            queued.message,
            teamId,
            (team, userId) => lookupSlackUser(deps.app, team, userId),
          ),
        );
        const effectiveUserText = currentText.userText;
        // Actor first, then credential projection. Dispatch already binds both
        // (and any delegated subject); other turns derive credentials from actor.
        let executionActor: Actor | undefined;
        let credentialContext: CredentialContext | undefined;
        if (options.execution) {
          // Dispatch always owns actor + credentials (including subject).
          executionActor = options.execution.dispatch.actor;
          credentialContext = options.execution.credentialContext;
        } else {
          const slackActor = await ensureSlackMessageActorIdentity(
            message,
            teamId,
            (team, userId) => lookupSlackUser(deps.app, team, userId),
          );
          await saveSlackActorAvatar(deps.app, slackActor);
          executionActor = slackActor;
          credentialContext = credentialContextForActor(slackActor);
        }
        if (!executionActor || !credentialContext) {
          throw new Error("Slack reply execution requires an actor");
        }
        const actor = "userId" in executionActor ? executionActor : undefined;
        const slackActorId = actor?.userId;

        const preparedState =
          options.preparedState ??
          (await deps.prepareTurnState({
            thread,
            message,
            text: currentText,
            explicitMention: Boolean(
              options.explicitMention || message.isMention,
            ),
            queuedMessages: options.queuedMessages,
            destination,
            locationConfiguration: options.execution?.locationConfiguration,
            context: {
              conversationId,
              threadId,
              actorId: slackActorId,
              channelId,
              runId,
            },
            skipBackfill: options.skipBackfill,
          }));

        const slackMessageTs = getMessageTimestamp(message);
        const turnId =
          options.execution?.turnId ?? buildDeterministicTurnId(message.id);
        let beforeFirstResponsePostCalled = false;
        const beforeFirstResponsePost = async (): Promise<void> => {
          if (beforeFirstResponsePostCalled) {
            return;
          }
          beforeFirstResponsePostCalled = true;
          await options.beforeFirstResponsePost?.();
        };
        const postAuthPauseNotice = async (
          providerDisplayName: string,
          requestText?: string,
        ): Promise<void> => {
          if (!actor) {
            throw new Error("Slack auth pause notice requires an actor");
          }
          if (!postsRunNotices(options.execution?.dispatch)) {
            return;
          }
          const text = buildAuthPauseResponse(
            actor.userId,
            providerDisplayName,
            requestText,
          );
          try {
            await beforeFirstResponsePost();
            await sendSlackReply(deps.app, {
              ...replyTarget,
              conversationId,
              replyAttribution: options.execution?.dispatch?.replyAttribution,
              text,
            });
          } catch (error) {
            logException(error, "slack.auth_pause.notice_post.failed", {
              "app.slack.reply_stage": "thread_reply_auth_pause_notice",
              ...(messageTs
                ? { "messaging.message.id": messageTs }
                : undefined),
              ...getSlackErrorObservabilityAttributes(error),
            });
          }
        };
        let activeTurnId = preparedState.conversation.processing.activeTurnId;
        const resolveSteeringMessages = async (
          queuedMessages: QueuedTurnMessage[],
        ): Promise<AgentSteeringMessage[]> => {
          return await mapBounded(queuedMessages, async (queued) => {
            const attachments = queued.message.attachments;
            // An answer steers in as its Inbox item tag.
            const inboxItemInput = await loadInboxItemInput(
              deps.app,
              getMessageInboxItemChange(queued.message),
            );
            return {
              actor: inboundMessageActor(queued),
              ...(inboxItemInput ? { kind: "runtime" as const } : undefined),
              provenance: inboundMessageProvenance(queued, teamId),
              text: inboxItemInput?.text ?? queued.userText,
              timestampMs: queued.message.metadata.dateSent.getTime(),
              omittedImageAttachmentCount:
                !canReadImages(bot) && hasPotentialImageAttachment(attachments)
                  ? countPotentialImageAttachments(attachments)
                  : 0,
              attachments: await deps.resolveUserAttachments(attachments, {
                conversationId,
                threadId,
                actorId: queued.message.author.userId,
                channelId,
                runId,
                conversation: preparedState.conversation,
                messageTs: getMessageTimestamp(queued.message),
              }),
            };
          });
        };
        /** Save new messages before completing the mailbox delivery. */
        const saveMessagesForPausedTurn = async (
          pausedTurnId: string,
        ): Promise<boolean> => {
          if (!conversationId) {
            return true;
          }
          const messagesForPausedTurn = [
            ...(options.queuedMessages ?? []),
            {
              explicitMention: Boolean(
                options.explicitMention || message.isMention,
              ),
              message,
              rawText: currentText.rawText,
              userText: currentText.userText,
            },
          ].filter(
            // Redelivery of the paused Turn's own message must not duplicate
            // the prompt that already started the session.
            (queued) =>
              buildDeterministicTurnId(queued.message.id) !== pausedTurnId,
          );
          if (messagesForPausedTurn.length === 0) {
            return true;
          }
          const steeringMessages = (
            await resolveSteeringMessages(messagesForPausedTurn)
          ).map((steering) => ({
            message: buildSteeringPiMessage(steering),
            provenance: steering.provenance,
          }));
          return saveSteeringMessages(deps.app, {
            conversationId,
            messages: steeringMessages,
          });
        };
        if (preparedState.userMessageAlreadyReplied) {
          const deliveredMessage = [...preparedState.conversation.messages]
            .reverse()
            .find(
              (candidate) =>
                candidate.role === "assistant" &&
                candidate.id.startsWith(`${turnId}:assistant:`) &&
                candidate.meta?.replied === true,
            );
          options.onTurnDeliveryAccepted?.(deliveredMessage?.meta?.slackTs);
          options.onTurnOutcome?.({ outcome: "completed" });
          await persistThreadStateById(deps.app, conversationId, {
            conversation: preparedState.conversation,
          });
          await options.onTurnStatePersisted?.();
          await options.ack?.();
          await options.onTurnCompleted?.();
          return;
        }
        if (conversationId && activeTurnId) {
          const pausedTurn = await deps.pausedTurns.get({
            conversationId,
            turnId: activeTurnId,
          });
          if (pausedTurn) {
            // Save agent input before resuming the Turn. Complete the mailbox
            // delivery only after that input is visible in agent history.
            if (!(await saveMessagesForPausedTurn(pausedTurn.turnId))) {
              // A resumed Run is saving the same history. Keep this mailbox
              // delivery pending until that Run finishes.
              throw new TurnInputDeferredError();
            }
            try {
              await deps.pausedTurns.wake(pausedTurn);
            } catch (error) {
              logException(error, "agent.continue.schedule.failed", {
                "app.ai.resume_session_version": pausedTurn.expectedVersion,
                "app.ai.resume_session_id": pausedTurn.turnId,
                ...(messageTs
                  ? { "messaging.message.id": messageTs }
                  : undefined),
              });
              throw error;
            }

            await persistThreadStateById(deps.app, conversationId, {
              conversation: preparedState.conversation,
            });
            await options.onTurnStatePersisted?.();
            await options.ack?.();
            return;
          }

          const sessionRecord = await getTurnRecord(
            deps.app,
            conversationId,
            activeTurnId,
          );
          if (sessionRecord?.state === "paused") {
            if (sessionRecord.resumeReason === "auth") {
              // A user follow-up gets its own Turn. The Turn that waits for
              // authorization stays paused, so a later authorization can
              // still resume it. Only one Run has the Conversation lease, so
              // the two Turns do not run at the same time.
              markTurnClosed({
                conversation: preparedState.conversation,
                nowMs: Date.now(),
                sessionId: activeTurnId,
              });
              activeTurnId = undefined;
            } else {
              await failTurnRecord(deps.app, {
                conversationId,
                expectedVersion: sessionRecord.version,
                turnId: activeTurnId,
                errorMessage:
                  "Awaiting paused-turn metadata could not be materialized",
              });
              markTurnFailed({
                conversation: preparedState.conversation,
                nowMs: Date.now(),
                sessionId: activeTurnId,
                markConversationMessage,
              });
              activeTurnId = undefined;
            }
          }
        }
        const configReply = options.execution?.skipProviderDefaultConfig
          ? undefined
          : await maybeApplyProviderDefaultConfigRequest({
              locationConfiguration: preparedState.locationConfiguration,
              actorId: actor?.userId,
              text: effectiveUserText,
            });
        if (configReply) {
          await beforeFirstResponsePost();
          await sendSlackReply(deps.app, {
            ...replyTarget,
            conversationId,
            text: configReply.text,
          });
          markConversationMessage(
            preparedState.conversation,
            preparedState.userMessageId,
            {
              replied: true,
              skippedReason: undefined,
            },
          );
          upsertConversationMessage(preparedState.conversation, {
            id: buildDeterministicAssistantMessageId(turnId),
            role: "assistant",
            text: normalizeConversationText(configReply.text),
            createdAtMs: Date.now(),
            author: {
              userName: bot.userName,
              isBot: true,
            },
            meta: {
              replied: true,
              source: "slack",
            },
          });
          await persistThreadStateById(deps.app, conversationId, {
            conversation: preparedState.conversation,
          });
          await options.onTurnStatePersisted?.();
          await options.ack?.();
          return;
        }
        startActiveTurn({
          conversation: preparedState.conversation,
          nextTurnId: turnId,
        });
        if (conversationId && preparedState.userMessageId) {
          await turnLifecycle.start({
            conversationId,
            createdAtMs: Date.now(),
            inputMessageIds: [
              ...new Set([
                ...(options.queuedMessages ?? []).map(
                  (queued) => queued.message.id,
                ),
                preparedState.userMessageId,
              ]),
            ],
            surface: options.execution?.surface ?? "slack",
            threadContextThroughSeq: latestConversationMessageSeq(
              preparedState.conversation,
            ),
            turnId,
          });
        }
        if (conversationId) {
          const turnStartedAtMs = message.metadata.dateSent.getTime();
          // Record the diagnostic summary without delaying the reply.
          void recordTurnSummary(deps.app, {
            channelName,
            conversationId,
            turnId: turnId,
            sliceId: 1,
            startedAtMs: turnStartedAtMs,
            state: "running",
            surface: options.execution?.surface ?? "slack",
            dispatchId: options.execution?.dispatch?.id,
            actor: executionActor,
            destination,
            destinationVisibility,
            source,
            traceId: getActiveTraceId(),
          }).catch((error) => {
            logException(error, "agent.turn.summary_record.failed", {
              "app.agent.turn.state": "running",
            });
          });
        }
        setTags({
          conversationId,
        });
        if (shouldEmitDevAgentTrace(deps.app)) {
          logInfo("agent.turn.started", {
            "app.message.id": message.id,
            ...(messageTs ? { "messaging.message.id": messageTs } : undefined),
          });
        }
        await persistThreadStateById(deps.app, conversationId, {
          conversation: preparedState.conversation,
        });
        await options.onTurnStatePersisted?.();

        if (actor) {
          setSentryUser({
            id: actor.userId,
            ...(actor.userName ? { username: actor.userName } : undefined),
            ...(actor.email ? { email: actor.email } : undefined),
          });
        }
        if (actor?.userName) {
          setTags({ userName: actor.userName });
        }
        const turnAttachments = collectAttachments(
          message,
          options.queuedMessages,
        );
        const userAttachments = await deps.resolveUserAttachments(
          turnAttachments,
          {
            conversationId,
            threadId,
            actorId: slackActorId,
            channelId,
            runId,
            conversation: preparedState.conversation,
            messageTs: slackMessageTs,
          },
        );
        const omittedImageAttachmentCount =
          !canReadImages(bot) && hasPotentialImageAttachment(turnAttachments)
            ? countPotentialImageAttachments(turnAttachments)
            : 0;
        const status = createSlackAdapterAssistantStatusSession({
          channelId: assistantThreadContext?.channelId,
          threadTs: assistantThreadContext?.threadTs,
          getSlackAdapter: deps.getSlackAdapter,
          loadingMessages: bot.loadingMessages,
        });
        // `running`: an error fails the Turn. `settled`: the result is
        // delivered or chosen silent, so a later error only logs and never
        // posts a second, failure reply. `released`: this Run saved the end of
        // the Turn, or another owner finishes it. The cast keeps all three
        // values, because `saveResult` sets `settled` inside a callback.
        let runState = "running" as "running" | "settled" | "released";
        let acceptedReply: { slackTs?: string } | undefined;
        let turnCompletionNotified = false;
        const recordDispatchOutcome = async (
          dispatchOutcome: "blocked" | "completed" | "failed",
          state: "completed" | "failed",
        ): Promise<void> => {
          const dispatchId = options.execution?.dispatch?.id;
          if (!dispatchId) {
            return;
          }
          await recordTurnSummary(deps.app, {
            channelName,
            conversationId,
            destination,
            destinationVisibility,
            dispatchId,
            dispatchOutcome,
            ...(acceptedReply?.slackTs
              ? { resultMessageId: acceptedReply.slackTs }
              : undefined),
            turnId: turnId,
            sliceId: 1,
            source,
            startedAtMs: message.metadata.dateSent.getTime(),
            state,
            surface: options.execution?.surface ?? "slack",
          });
        };
        let boundaryFailureCode: "agent_run_failed" | "delivery_failed" =
          "agent_run_failed";
        let terminalDispatchFailureOutcome: "blocked" | undefined;
        const notifyTurnCompleted = async (): Promise<void> => {
          if (turnCompletionNotified) {
            return;
          }
          await options.onTurnCompleted?.();
          turnCompletionNotified = true;
        };
        /** Post and record one completed assistant message in the active thread. */
        const deliverAssistantMessage = async (
          reply: AssistantMessage | string,
          terminalDispatchOutcome?: "blocked" | "failed",
        ): Promise<void> => {
          const agentMessage = typeof reply === "string" ? undefined : reply;
          const text =
            typeof reply === "string" ? reply : getAssistantReplyText(reply);
          if (!text?.trim()) {
            return;
          }
          boundaryFailureCode = "delivery_failed";
          const cards = await loadPendingMessageCards(deps.app, conversationId);
          let slackMessageTs: string[] = [];
          const messageDestinations: Array<{
            destination: Extract<Destination, { platform: "slack" }>;
            messageId: string;
          }> = [];
          // Prep runs outside the post try/catch so non-Slack failures are not
          // classified as retryable delivery errors.
          await beforeFirstResponsePost();
          try {
            const outcomes = options.execution?.dispatch?.outcomes;
            if (outcomes) {
              for (const outcome of outcomes) {
                // oxlint-disable-next-line no-await-in-loop -- Post to one destination at a time, so a failed post stops the rest.
                const messageIds = await sendSlackReply(deps.app, {
                  cards,
                  channelId: outcome.destination.channelId,
                  formatting: {
                    configuration: preparedState.configuration,
                    teamId: outcome.destination.teamId,
                  },
                  conversationId,
                  replyAttribution:
                    options.execution?.dispatch?.replyAttribution,
                  text,
                  threadTs: outcome.destination.threadTs,
                });
                slackMessageTs.push(...messageIds);
                // A thread reply binds the thread, so replies there reach
                // this Conversation. Its work runs at one Destination, so a
                // thread elsewhere, such as the creator's DM, stays unbound
                // and a reply there starts its own Conversation.
                if (!sameDestination(outcome.destination, destination)) {
                  continue;
                }
                messageDestinations.push(
                  ...messageIds.map((messageId) => ({
                    destination: outcome.destination,
                    messageId: outcome.destination.threadTs ?? messageId,
                  })),
                );
              }
            } else if (
              // Read the pause at reply time: a person can detach or publish
              // the Conversation while this Turn runs. The reply stays in
              // the transcript.
              !(await isConversationDeliveryPaused(deps.app, conversationId))
            ) {
              slackMessageTs = await sendSlackReply(deps.app, {
                ...replyTarget,
                cards,
                conversationId,
                formatting: {
                  configuration: preparedState.configuration,
                  teamId: destination.teamId,
                },
                replyAttribution: options.execution?.dispatch?.replyAttribution,
                text,
              });
              messageDestinations.push(
                ...slackMessageTs.map((messageId) => ({
                  destination,
                  messageId: replyTarget.threadTs ?? messageId,
                })),
              );
            }
          } catch (error) {
            if (isRetryableSlackPostError(error)) {
              throw new RetryableDeliveryError(error);
            }
            const eventId = logException(error, "slack.thread.post.failed", {
              "app.slack.reply_stage": "thread_reply",
              ...(messageTs
                ? { "messaging.message.id": messageTs }
                : undefined),
              ...getSlackErrorObservabilityAttributes(error),
            });
            throw new ConversationTurnBoundaryError({
              cause: error,
              ...(eventId ? { eventId } : undefined),
              failureCode: "delivery_failed",
            });
          }
          const slackTs = slackMessageTs.at(-1);
          acceptedReply = { slackTs };
          options.onTurnDeliveryAccepted?.(slackTs);
          const recordedMessageId = recordDeliveredAssistantMessage({
            assistantName: bot.userName,
            cards,
            conversation: preparedState.conversation,
            sessionId: turnId,
            source: "slack",
            text,
            userMessageId: preparedState.userMessageId,
          });
          if (slackTs) {
            markConversationMessage(
              preparedState.conversation,
              recordedMessageId,
              { slackTs },
            );
          }
          try {
            await persistWithRetry(() =>
              commitAcceptedReply(deps.app, {
                ...(agentMessage ? { agentMessage } : undefined),
                conversation: preparedState.conversation,
                conversationMessageId: recordedMessageId,
                conversationId,
                ...(options.execution?.dispatch &&
                messageDestinations.length > 0
                  ? {
                      providerConversationBindings: messageDestinations.map(
                        ({ destination: messageDestination, messageId }) => ({
                          provider: "slack",
                          providerDestinationId: messageDestination.channelId,
                          providerTenantId: messageDestination.teamId,
                          providerConversationId: messageId,
                        }),
                      ),
                    }
                  : undefined),
              }),
            );
            await options.onTurnStatePersisted?.();
          } catch (error) {
            logException(
              error,
              "slack.assistant.message_post_delivery_persist.failed",
            );
          }
          if (slackTs && options.execution?.dispatch?.id) {
            try {
              await persistWithRetry(() =>
                recordTurnSummary(deps.app, {
                  channelName,
                  conversationId,
                  destination,
                  destinationVisibility,
                  dispatchId: options.execution?.dispatch?.id,
                  resultMessageId: slackTs,
                  turnId: turnId,
                  sliceId: 1,
                  source,
                  startedAtMs: message.metadata.dateSent.getTime(),
                  ...(terminalDispatchOutcome
                    ? { dispatchOutcome: terminalDispatchOutcome }
                    : undefined),
                  state: terminalDispatchOutcome ? "failed" : "running",
                  surface: options.execution?.surface ?? "slack",
                }),
              );
            } catch (error) {
              logException(error, "agent.turn.delivery_receipt_persist.failed");
            }
          }
          boundaryFailureCode = "agent_run_failed";
        };

        try {
          const loadedPiMessages = await loadPiMessagesForTurn(deps.app, {
            conversationId,
            activeTurnId,
          });
          let piMessages = loadedPiMessages.piMessages;
          // Batched steering below is this Turn's input, not earlier history.
          const hasHistory = Boolean(piMessages?.length);
          // Each batched steering message keeps its own Actor and authority.
          const batchedSteeringMessages = (
            await resolveSteeringMessages(
              (options.queuedMessages ?? []).filter(
                (queued) => queued.explicitMention,
              ),
            )
          ).map((steering) => ({
            message: buildSteeringPiMessage(steering),
            provenance: steering.provenance,
          }));
          // Save the batch before starting the Run so every Actor stays attached
          // to the right instruction. The first Turn checkpoint can then reuse
          // that saved history.
          if (
            !(await saveSteeringMessages(deps.app, {
              conversationId,
              messages: batchedSteeringMessages,
            }))
          ) {
            // A resumed Run is saving the same history. Keep this mailbox
            // delivery pending and do not start without the saved messages.
            throw new TurnInputDeferredError();
          }
          if (batchedSteeringMessages.length > 0) {
            // A repeated mailbox delivery may reload saved steering messages.
            // Add only messages that are not already in agent history.
            const newSteeringMessages = withoutSavedSteeringMessages(
              piMessages ?? [],
              batchedSteeringMessages.map((entry) => entry.message),
              (message) => message,
            );
            if (newSteeringMessages.length > 0) {
              piMessages = [...(piMessages ?? []), ...newSteeringMessages];
            }
          }

          status.update();
          // Title generation is automatic on transcript persist. DM threads only
          // project the stored/in-flight title to Slack once it settles. The
          // turn does not wait for slow titles; the worker's waitUntil owns it.
          const titleProjection = resolveConversationTitle(deps.app, {
            conversationId,
          })
            .then(async (title) => {
              if (!title) return;
              await maybeSyncAssistantTitle({
                channelId: assistantThreadContext?.channelId,
                getSlackAdapter: deps.getSlackAdapter,
                threadTs: assistantThreadContext?.threadTs,
                title,
              });
            })
            .catch((error) => {
              logException(error, "conversation.title.task.failed");
            });
          deps.waitUntil?.(titleProjection);
          const toolChannelId = channelId;
          const activeInstructionAuthorId =
            actor?.userId ?? parseActorUserId(message.author.userId);
          const activeInstructionAuthorName =
            actor?.fullName ?? actor?.userName;
          const promptConversationContext = await buildTurnThreadContext(
            deps.app,
            {
              assistantName: bot.userName,
              conversation: preparedState.conversation,
              conversationId,
              // Queued mentions steer in as history. Queued untagged Messages
              // reach the agent only through thread context.
              excludeMessageIds: [
                ...(options.queuedMessages ?? [])
                  .filter((queued) => queued.explicitMention)
                  .map((queued) => queued.message.id),
                ...(preparedState.userMessageId
                  ? [preparedState.userMessageId]
                  : []),
              ],
              hasHistory,
              turnId,
            },
          );
          const drainSteeringMessages = options.drainSteeringMessages
            ? async (
                accept: (messages: AgentSteeringMessage[]) => Promise<void>,
              ): Promise<AgentSteeringMessage[]> => {
                let acceptedMessages: AgentSteeringMessage[] | undefined;
                const drained = await options.drainSteeringMessages!(
                  async (queuedMessages) => {
                    acceptedMessages =
                      await resolveSteeringMessages(queuedMessages);
                    // Record before accepting, so a failed write leaves the
                    // messages pending instead of missing from the transcript.
                    for (const queued of queuedMessages) {
                      upsertConversationMessage(
                        preparedState.conversation,
                        toConversationMessage({
                          entry: queued.message,
                          explicitMention: queued.explicitMention,
                          text: queued.userText,
                        }),
                      );
                    }
                    await persistConversationMessages(deps.app, {
                      conversation: preparedState.conversation,
                      conversationId,
                    });
                    await accept(acceptedMessages);
                  },
                  { conversationContext: preparedState.conversationContext },
                );
                return (
                  acceptedMessages ?? (await resolveSteeringMessages(drained))
                );
              }
            : undefined;
          const location = (
            await deps.app.stores.conversations.get({ conversationId })
          )?.location;
          const savedInput = await savedInputInstruction(deps.app, {
            runtime: Boolean(options.execution?.dispatch),
            reviewItemChange: getMessageInboxItemChange(message),
            text: effectiveUserText,
          });
          const run: AgentRun = {
            conversationId,
            turnId,
            ...(runId ? { runId } : undefined),
            instruction: {
              actor: {
                ...(activeInstructionAuthorId
                  ? { authorId: activeInstructionAuthorId }
                  : undefined),
                ...(activeInstructionAuthorName
                  ? { authorName: activeInstructionAuthorName }
                  : undefined),
                ...(slackMessageTs ? { slackTs: slackMessageTs } : undefined),
              },
              ...(await withHeldInput(
                deps.app,
                {
                  conversation: preparedState.conversation,
                  conversationId,
                  turnId,
                },
                savedInput,
              )),
              context: promptConversationContext,
              inboundAttachmentCount: turnAttachments.length,
              omittedImageAttachmentCount,
              attachments: userAttachments,
            },
            // Steering added after the load is not in `seqs`, so it belongs
            // to this Turn.
            history: piMessages
              ? { messages: piMessages, seqs: loadedPiMessages.seqs }
              : undefined,
            credentialContext,
            // Always set the execution Actor when known.
            actor: executionActor,
            // A dispatch runs as its own Actor, whatever its message says.
            ...(!options.execution && message.author.isBot === true
              ? { actorIsApp: true }
              : undefined),
            slackConversation,
            source,
            ...(location ? { location } : undefined),
            destination,
            surface: options.execution?.surface ?? "slack",
            dispatch: options.execution?.dispatch,
            toolChannelId,
            slackActionToken,
            environment: {
              configuration: preparedState.configuration,
              locationConfiguration: preparedState.locationConfiguration,
            },
            disabledFeatures:
              options.execution?.disabledFeatures ??
              (message.author.isBot === true
                ? (["interactive-auth"] as const)
                : undefined),
            deadlineAtMs: getTurnRequestDeadline()?.deadlineAtMs,
            signal: options.stopSignal,
            state: {
              pendingAuth: preparedState.conversation.processing.pendingAuth,
              sandboxRef: preparedState.sandboxRef,
            },
            onEvent: async (event) => {
              if (event.type === "status") {
                status.update({ text: event.text });
                return;
              }
              if (event.type === "tool_started") {
                options.onToolInvocation?.({
                  params: event.params,
                  toolName: event.toolName,
                });
              }
            },
            ...(deliversFinalText(options.execution?.dispatch)
              ? { delivery: deliverAssistantMessage }
              : undefined),
            durability: {
              onInputCommitted: options.ack,
              drainSteeringMessages,
              shouldYield: options.shouldYield,
              checkIn: options.checkIn,
              onSandboxRefChanged: async (sandboxRef) => {
                await persistThreadStateById(deps.app, conversationId, {
                  sandboxRef,
                });
              },
              recordPendingAuth: async (pendingAuth) => {
                preparedState.conversation.processing.pendingAuth = pendingAuth;
                await persistThreadStateById(deps.app, conversationId, {
                  conversation: preparedState.conversation,
                });
              },
            },
          };
          let completedResult: AgentRunResult | undefined;
          const saveResult = async (result: AgentRunResult) => {
            options.stopSignal?.throwIfAborted();
            let finalResult = result;
            setTags({ modelId: finalResult.diagnostics.modelId });
            const diagnosticsAttributes =
              getAgentTurnDiagnosticsAttributes(finalResult);
            setSpanAttributes(diagnosticsAttributes);
            let failureEventId: string | undefined;
            let failureReason: ConversationTurnFailureReason | undefined;
            if (finalResult.diagnostics.outcome !== "success") {
              const finalized = finalizeFailedTurnReplyWithEvent(deps.app, {
                reply: finalResult,
              });
              finalResult = finalized.reply;
              failureEventId = finalized.eventId;
              failureReason = finalized.failureReason;
            }
            const reply = finishedRunReply(
              finalResult,
              options.execution?.dispatch,
            );
            if (reply !== undefined) {
              await deliverAssistantMessage(reply);
            }
            const turnResult = runDispatchOutcome(finalResult);
            runState = "settled";
            boundaryFailureCode = "agent_run_failed";

            const completedState = buildDeliveredTurnStatePatch({
              conversation: preparedState.conversation,
              reply: finalResult,
              sessionId: turnId,
              userMessageId: preparedState.userMessageId,
            });
            let saveFailed = false;
            let saveFailureEventId: string | undefined;
            try {
              // Save the accepted delivery first so recovery cannot send the
              // reply again. Save Conversation messages next and Redis state
              // last.
              if (conversationId && finalResult.piMessages?.length) {
                await saveTurnCheckpoint(deps.app, {
                  mode: "completed",
                  channelName,
                  conversationId,
                  turnId,
                  durationMs: finalResult.diagnostics.durationMs,
                  usage: finalResult.diagnostics.usage,
                  destination,
                  destinationVisibility,
                  source,
                  sliceId: 1,
                  dispatchOutcome: turnResult.outcome,
                  ...(options.execution?.dispatch && turnResult.errorMessage
                    ? { errorMessage: turnResult.errorMessage }
                    : undefined),
                  ...(acceptedReply?.slackTs
                    ? { resultMessageId: acceptedReply.slackTs }
                    : undefined),
                  messages: finalResult.piMessages,
                  actor: executionActor,
                  surface: options.execution?.surface ?? "slack",
                  dispatchId: options.execution?.dispatch?.id,
                });
              } else if (conversationId) {
                await recordTurnSummary(deps.app, {
                  channelName,
                  conversationId,
                  cumulativeDurationMs: finalResult.diagnostics.durationMs,
                  cumulativeUsage: finalResult.diagnostics.usage,
                  turnId,
                  sliceId: 1,
                  startedAtMs: message.metadata.dateSent.getTime(),
                  state: "completed",
                  actor: executionActor,
                  destination,
                  destinationVisibility,
                  source,
                  surface: options.execution?.surface ?? "slack",
                  dispatchId: options.execution?.dispatch?.id,
                  dispatchOutcome: turnResult.outcome,
                  ...(acceptedReply?.slackTs
                    ? { resultMessageId: acceptedReply.slackTs }
                    : undefined),
                  traceId: getActiveTraceId(),
                });
              }
              await persistWithRetry(() =>
                persistConversationMessages(deps.app, {
                  conversation: completedState.conversation,
                  conversationId,
                }),
              );
              await persistThreadRuntimeStateWithRetry(
                deps.app,
                conversationId,
                completedState,
              );
              const automatedTurnLimit =
                await recordFinishedTurnForAutomatedLimit(deps.app, {
                  conversationId,
                  maxTurns: bot.maxConsecutiveAutomatedTurns,
                  source,
                });
              const notice = await holdAtAutomatedTurnLimit({
                app: deps.app,
                conversationId,
                maxTurns: bot.maxConsecutiveAutomatedTurns,
                turnId,
                update: automatedTurnLimit,
              });
              if (notice) {
                await postAutomatedTurnLimitNotice(deps.app, {
                  conversationId,
                  notice,
                  source,
                });
              }
            } catch (saveError) {
              // The user already saw the reply. Record the save failure without
              // posting a second error reply.
              saveFailed = true;
              saveFailureEventId = logException(
                saveError,
                "slack.reply.post_delivery_commit.failed",
                messageTs ? { "messaging.message.id": messageTs } : {},
              );
            }
            preparedState.conversation = completedState.conversation;
            options.onTurnOutcome?.(turnResult);
            completedResult = finalResult;

            if (saveFailed) {
              return {
                ...(saveFailureEventId
                  ? { eventId: saveFailureEventId }
                  : undefined),
                failureCode: "persistence_failed" as const,
                outcome: "failed" as const,
              };
            }
            if (finalResult.diagnostics.outcome === "success") {
              return {
                outcome: acceptedReply
                  ? ("success" as const)
                  : ("no_reply" as const),
              };
            }
            return {
              ...(failureEventId ? { eventId: failureEventId } : undefined),
              failureCode: "model_execution_failed" as const,
              ...(failureReason ? { failureReason } : undefined),
              outcome: "failed" as const,
            };
          };
          const outcome = await deps.executeTurn(run, saveResult);
          if (outcome.status === "awaiting_auth") {
            await recordDispatchOutcome("blocked", "failed");
            options.onTurnOutcome?.({ outcome: "blocked" });
            if (!actor) {
              const authFailureEventId = logException(
                new Error(
                  `Subscribed Slack turn requires ${outcome.providerDisplayName} authorization`,
                ),
                "subscribed_message.authorization.required",
                { "app.ai.failure_code": "agent_run_failed" },
              );
              const text = `I could not act on this subscribed event because ${outcome.providerDisplayName} needs user authorization. Ask me in this thread to connect ${outcome.providerDisplayName} before retrying.`;
              await deliverAssistantMessage(text);
              markTurnClosed({
                conversation: preparedState.conversation,
                nowMs: Date.now(),
                sessionId: turnId,
              });
              await persistThreadStateById(deps.app, conversationId, {
                conversation: preparedState.conversation,
              });
              if (conversationId) {
                await turnLifecycle.fail({
                  conversationId,
                  createdAtMs: Date.now(),
                  ...(authFailureEventId
                    ? { eventId: authFailureEventId }
                    : undefined),
                  failureCode: "agent_run_failed",
                  turnId,
                });
                await indexEndedTurnEvents(deps.app, {
                  conversationId,
                  turnId,
                });
              }
              runState = "released";
              return;
            }
            await postAuthPauseNotice(
              outcome.providerDisplayName,
              outcome.requestText,
            );
            completeAuthPauseTurn({
              conversation: preparedState.conversation,
              sessionId: turnId,
            });
            await persistThreadStateById(deps.app, conversationId, {
              conversation: preparedState.conversation,
            });
            runState = "released";
            return;
          }
          if (outcome.status === "suspended") {
            options.onTurnOutcome?.({ outcome: "awaiting_resume" });
            // Soft yield follows shouldYield(). Hard timeout under a worker that
            // can hand the lease back also yields so the next wake gets a full
            // host budget. Live webhook paths have no shouldYield and schedule a
            // wake instead.
            if (
              options.shouldYield &&
              (options.shouldYield() || outcome.reason === "timeout")
            ) {
              throw new CooperativeTurnYieldError();
            }
            if (!destination || !conversationId) {
              throw new Error(
                "Paused turn requires a destination and conversation id",
              );
            }
            try {
              await deps.pausedTurns.wake({
                conversationId,
                destination,
                turnId: turnId,
                expectedVersion: outcome.resumeVersion,
              });
              runState = "released";
            } catch (scheduleError) {
              logException(scheduleError, "agent.continue.schedule.failed", {
                ...(messageTs
                  ? { "messaging.message.id": messageTs }
                  : undefined),
                "app.ai.resume_session_version": outcome.resumeVersion,
              });
              throw scheduleError;
            }
            return;
          }

          if (!completedResult) {
            throw new Error("Completed Turn did not save a result");
          }
          if (shouldEmitDevAgentTrace(deps.app)) {
            logInfo("agent.turn.completed", {
              "app.ai.outcome": completedResult.diagnostics.outcome,
              "app.ai.tool_call_count":
                completedResult.diagnostics.toolCalls.length,
              "app.ai.tool_error_results":
                completedResult.diagnostics.toolErrorCount,
            });
          }
          await notifyTurnCompleted();
          if (
            completedResult.diagnostics.outcome === "success" &&
            conversationId
          ) {
            try {
              await scheduleSessionCompletedPluginTasks(
                deps.app,
                {
                  conversationId,
                  sessionId: turnId,
                },
                deps.sendPluginTask,
              );
            } catch (error) {
              logException(
                error,
                "plugin.session.completed_task_schedule.failed",
              );
            }
          } else if (conversationId) {
            await indexEndedTurnEvents(deps.app, { conversationId, turnId });
          }
        } catch (error) {
          if (runState === "settled") {
            // Errors after the completed run produced output or intentional
            // silence (redundant-ack cleanup, completion callbacks) must not
            // fail the turn or trigger the visible failure fallback.
            // Still mark the turn completed so processing reactions run the
            // complete lifecycle (remove thinking + add done), including for
            // reaction-only / no-reply turns with no thread post.
            logException(
              error,
              "slack.reply.post_delivery_commit.failed",
              messageTs ? { "messaging.message.id": messageTs } : {},
            );
            try {
              await notifyTurnCompleted();
            } catch (completionError) {
              logException(
                completionError,
                "slack.reply.post_delivery_completion_callback.failed",
                messageTs ? { "messaging.message.id": messageTs } : {},
              );
            }
            return;
          }
          if (error instanceof CooperativeTurnYieldError) {
            runState = "released";
            throw error;
          }
          if (error instanceof TurnInputDeferredError) {
            runState = "released";
            throw error;
          }
          // Another worker holds the Lease and owns this Turn's outcome.
          const leaseLoss =
            error instanceof AgentRunError ? error.cause : error;
          if (isTurnInputCommitLostError(leaseLoss)) {
            runState = "released";
            throw leaseLoss;
          }
          const runFailure =
            error instanceof AgentRunError ? error.cause : error;
          if (options.stopSignal?.aborted) {
            runState = "released";
            await abandonTurnRecord(deps.app, {
              conversationId,
              turnId,
              errorMessage: "Turn interrupted",
            });
            markConversationMessage(
              preparedState.conversation,
              preparedState.userMessageId,
              {
                replied: false,
                skippedReason: "turn interrupted",
              },
            );
            markTurnClosed({
              conversation: preparedState.conversation,
              nowMs: Date.now(),
              sessionId: turnId,
            });
            await persistThreadStateById(deps.app, conversationId, {
              conversation: preparedState.conversation,
            });
            await turnLifecycle.complete({
              conversationId,
              createdAtMs: Date.now(),
              outcome: "cancelled",
              turnId,
            });
            await indexEndedTurnEvents(deps.app, { conversationId, turnId });
            return;
          }
          const classifiedFailure =
            getConversationTurnBoundaryError(runFailure);
          const failureCause = classifiedFailure?.cause ?? runFailure;
          if (
            failureCause instanceof AuthorizationFlowDisabledError ||
            failureCause instanceof PluginCredentialFailureError
          ) {
            terminalDispatchFailureOutcome = "blocked";
          }
          const failureCode =
            classifiedFailure?.failureCode ?? boundaryFailureCode;
          const failureEventId =
            classifiedFailure?.eventId ??
            logException(failureCause, "slack.turn.execution.failed", {
              "app.ai.failure_code": failureCode,
            });
          throw new ConversationTurnBoundaryError({
            cause: failureCause,
            ...(failureEventId ? { eventId: failureEventId } : undefined),
            failureCode,
          });
        } finally {
          if (runState === "running") {
            markTurnFailed({
              conversation: preparedState.conversation,
              nowMs: Date.now(),
              sessionId: turnId,
              userMessageId: preparedState.userMessageId,
              markConversationMessage: (conversation, messageId, patch) => {
                markConversationMessage(conversation, messageId, patch);
              },
            });
            if (conversationId) {
              try {
                await recordTurnSummary(deps.app, {
                  channelName,
                  conversationId,
                  turnId: turnId,
                  sliceId: 1,
                  startedAtMs: message.metadata.dateSent.getTime(),
                  state: "failed",
                  actor,
                  destination,
                  destinationVisibility,
                  source,
                  surface: options.execution?.surface ?? "slack",
                  dispatchId: options.execution?.dispatch?.id,
                  ...(options.execution?.dispatch &&
                  terminalDispatchFailureOutcome
                    ? {
                        dispatchOutcome: terminalDispatchFailureOutcome,
                      }
                    : undefined),
                  traceId: getActiveTraceId(),
                });
                const sessionRecord = await getTurnRecord(
                  deps.app,
                  conversationId,
                  turnId,
                );
                if (sessionRecord) {
                  await failTurnRecord(deps.app, {
                    conversationId,
                    expectedVersion: sessionRecord.version,
                    turnId: turnId,
                    errorMessage:
                      "Agent turn failed before assistant output handling completed",
                  });
                }
              } catch (recordError) {
                logException(
                  recordError,
                  "agent.turn.failed_session_record_persist.failed",
                );
              }
            }
            await persistThreadStateById(deps.app, conversationId, {
              conversation: preparedState.conversation,
            });
            if (shouldEmitDevAgentTrace(deps.app)) {
              logWarn("agent.turn.failed");
            }
          }
          await status.clear();
        }
      },
    );
  };
}
