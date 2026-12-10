/**
 * Worker continue for paused turns under the conversation lease.
 *
 * Lives with mailbox + lease + checkpoint. Queue workers reach this through
 * app composition. Expected-version checks drop stale callbacks before
 * generation; started continues must durably record success, failure, auth
 * pause, or another safe pause boundary.
 */
import type { AppContext } from "@/app/context-types";
import { instructionActorFor } from "@/chat/agent/prompt";
import { withHeldInput } from "@/conversations/held-input";
import { savedInputInstruction } from "@/inbox/prompt-input";
import { logException, logWarn, setTags, withLogContext } from "@/chat/logging";
import { turnTriggerLogContext } from "@/chat/task-execution/turn-telemetry";
import { resumeSlackTurn } from "@/chat/providers/slack/resume";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import { hydrateConversationMessages } from "@/conversations/messages";
import {
  loadConversationProjection,
  recordAuthorizationCompleted,
} from "@/conversations/projection";
import { getTurnAuthorization } from "./authorized-turn";
import {
  createTurnLifecycle,
  loadTurnStart,
} from "@/conversations/turn-lifecycle";
import { savedTurnMessages } from "@/chat/task-execution/turn-membership";
import {
  completeTurnRecord,
  abandonTurnRecord,
  failTurnRecord,
  getTurnRecord,
  listTurnSummaries,
  recordTurnSummary,
  type TurnRecord,
  type TurnSummary,
} from "./turn-cursor";
import {
  loadTurnCheckpoint,
  lostWorkerBeforeFirstSave,
  pauseLostWorkerTurn,
} from "@/chat/task-execution/checkpoint";
import {
  getPersistedThreadState,
  getPersistedSandboxState,
  persistThreadStateById,
  getLocationConfigurationService,
} from "@/chat/runtime/thread-state";
import { buildDeliveredTurnStatePatch } from "@/chat/runtime/delivered-turn-state";
import {
  getTurnUserMessage,
  getTurnUserReplyAttachmentContext,
  getTurnUserSlackMessageTs,
} from "@/chat/runtime/turn-user-message";
import {
  markConversationMessage,
  turnHasReply,
} from "@/chat/services/conversation-memory";
import {
  markTurnClosed,
  markTurnCompleted,
  markTurnFailed,
} from "@/chat/runtime/turn";
import type { SendPluginTask } from "@/chat/plugins/task-runner";
import {
  getPausedTurnRequest,
  recordFailedDispatchTurn,
  type PausedTurnRequest,
  type PausedTurns,
} from "@/chat/task-execution/turn-wake";
import {
  resolveConversationRouting,
  resolveTurnResumeRouting,
  type TurnResumeRouting,
} from "@/chat/services/turn-session-routing";
import { resolveSlackReplyTarget, sendSlackReply } from "@/chat/slack/reply";
import type { ReplyAttribution } from "@sentry/junior-plugin-api";
import { getDispatchRecord } from "@/chat/agent-dispatch/store";
import { buildDispatchRoutingContext } from "@/chat/agent-dispatch/work";
import { postsRunNotices } from "@/conversations/kind-behavior";
import {
  buildTurnFailureResponse,
  requireTurnFailureEventId,
} from "@/chat/services/turn-failure-response";
import { isEventConversationMessage } from "@/chat/events/actor";
import type { AgentRunResult } from "@/chat/services/turn-result";
import type { AgentRunner } from "@/chat/runtime/agent-runner";
import { executeTurn } from "@/chat/runtime/turn-execution";
import type { AgentDurability, AgentRun } from "@/chat/agent/types";
import { persistAuthPauseTurnState } from "@/chat/runtime/auth-pause-state";
import { clearPendingAuth } from "@/chat/services/pending-auth";
import { requireSlackDestination } from "@/chat/destination";
import { latestProgressStatus } from "@/chat/runtime/report-progress";
import { resolveResumeExecutionIdentity } from "@/chat/task-execution/resume-identity";

/** Runtime ports for paused turn scheduling. */
export interface PausedTurnOptions {
  agentRunner: AgentRunner;
  app: AppContext;
  /** Exact persisted input ids accepted while running the paused turn. */
  inputMessageIds?: readonly string[];
  routingContext?: Pick<
    AgentRun,
    "actor" | "credentialContext" | "dispatch" | "surface"
  >;
  /** Sends the plugin tasks of a completed Turn. */
  sendPluginTask: SendPluginTask;
  /** Paused Turns of the app, on the queue that the app chose. */
  pausedTurns: PausedTurns;
}

/** Per-worker controls for one paused turn. */
export interface PausedTurnRunOptions {
  /** Builds the steering drain of the resumed Run for its Turn. */
  drainSteeringMessages?: (
    turn: TurnRecord,
  ) => AgentDurability["drainSteeringMessages"];
  shouldYield?: (() => boolean) | undefined;
  checkIn?: (() => Promise<boolean>) | undefined;
  /** Aborts the resumed Run when someone stops the Conversation. */
  stopSignal?: AbortSignal | undefined;
}

/** Persist a delivered paused-turn reply as the terminal thread state. */
async function persistCompletedReplyState(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  args: {
    turn: TurnRecord;
    reply: AgentRunResult;
  },
): Promise<void> {
  const currentState = await getPersistedThreadState(
    app,
    args.turn.conversationId,
  );
  const conversation = coerceThreadConversationState(currentState);
  await hydrateConversationMessages(app, {
    conversation,
    conversationId: args.turn.conversationId,
  });
  const userMessage = getTurnUserMessage(conversation, args.turn.turnId);
  const statePatch = buildDeliveredTurnStatePatch({
    conversation,
    reply: args.reply,
    sessionId: args.turn.turnId,
    userMessageId: userMessage?.id,
  });

  await persistThreadStateById(app, args.turn.conversationId, {
    ...statePatch,
  });
}

/** Mark the run record failed without masking the original paused-turn error. */
async function failTurnBestEffort(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    turn: TurnRecord;
    errorMessage: string;
  },
): Promise<void> {
  try {
    await failTurnRecord(app, {
      conversationId: args.turn.conversationId,
      expectedVersion: args.turn.version,
      turnId: args.turn.turnId,
      errorMessage: args.errorMessage,
    });
  } catch (error) {
    logException(
      error,
      "agent.continue.session_record.failure_persistence.failed",
      {
        "app.ai.conversation_id": args.turn.conversationId,
        "app.ai.session_id": args.turn.turnId,
      },
    );
  }
}

/** Persist failed thread and turn state after a paused run cannot finish. */
async function persistFailedReplyState(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  turn: TurnRecord,
  errorMessage = "Paused agent run failed while continuing",
): Promise<void> {
  const currentState = await getPersistedThreadState(app, turn.conversationId);
  const conversation = coerceThreadConversationState(currentState);
  await hydrateConversationMessages(app, {
    conversation,
    conversationId: turn.conversationId,
  });
  clearPendingAuth(conversation, turn.turnId);

  markTurnFailed({
    conversation,
    nowMs: Date.now(),
    sessionId: turn.turnId,
    userMessageId: getTurnUserMessage(conversation, turn.turnId)?.id,
    markConversationMessage,
  });

  await failTurnBestEffort(app, {
    turn,
    errorMessage,
  });
  await persistThreadStateById(app, turn.conversationId, {
    conversation,
  });
}

/** Close a paused turn that was stopped before it delivered a reply. */
async function persistStoppedTurnState(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  turn: TurnRecord,
): Promise<void> {
  await abandonTurnRecord(app, {
    conversationId: turn.conversationId,
    turnId: turn.turnId,
    errorMessage: "Turn interrupted",
  });
  const currentState = await getPersistedThreadState(app, turn.conversationId);
  const conversation = coerceThreadConversationState(currentState);
  await hydrateConversationMessages(app, {
    conversation,
    conversationId: turn.conversationId,
  });
  clearPendingAuth(conversation, turn.turnId);
  const userMessageId = getTurnUserMessage(conversation, turn.turnId)?.id;
  if (userMessageId) {
    markConversationMessage(conversation, userMessageId, {
      replied: false,
      skippedReason: "turn interrupted",
    });
  }
  markTurnClosed({
    conversation,
    nowMs: Date.now(),
    sessionId: turn.turnId,
  });
  await persistThreadStateById(app, turn.conversationId, { conversation });
}

/** Convert startup failures into durable failed state before rethrowing. */
async function failPausedTurnStart(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  args: {
    errorMessage: string;
    turn: TurnRecord;
  },
): Promise<void> {
  try {
    await persistFailedReplyState(app, args.turn, args.errorMessage);
  } catch (persistError) {
    await failTurnBestEffort(app, {
      turn: args.turn,
      errorMessage: "Paused turn failed before it could run",
    });
    logException(
      persistError,
      "agent.continue.startup_failure_persist.failed",
      {
        "app.ai.conversation_id": args.turn.conversationId,
        "app.ai.session_id": args.turn.turnId,
      },
    );
  }
}

function isPausedTurn(summary: TurnSummary): boolean {
  return (
    summary.state === "paused" &&
    (summary.resumeReason === "timeout" ||
      summary.resumeReason === "yield" ||
      summary.resumeReason === "retry" ||
      summary.resumeReason === "auth")
  );
}

async function failPausedTurn(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    errorMessage: string;
    expectedVersion?: number;
    summary: TurnSummary;
  },
): Promise<void> {
  const failed = await failTurnRecord(app, {
    conversationId: args.conversationId,
    expectedVersion: args.expectedVersion ?? args.summary.version,
    turnId: args.summary.turnId,
    errorMessage: args.errorMessage,
  });
  if (!failed) return;

  await recordFailedDispatchTurn(app, failed);
}

/**
 * Continue one paused Slack agent run from durable conversation state.
 *
 * Returns false when the session became stale before generation began.
 */
export async function runPausedTurn(
  payload: PausedTurnRequest,
  options: PausedTurnOptions,
  runOptions: PausedTurnRunOptions = {},
): Promise<boolean> {
  return withLogContext({ conversationId: payload.conversationId }, () =>
    runPausedTurnInContext(payload, options, runOptions),
  );
}

async function runPausedTurnInContext(
  payload: PausedTurnRequest,
  options: PausedTurnOptions,
  runOptions: PausedTurnRunOptions,
): Promise<boolean> {
  const destination = requireSlackDestination(
    payload.destination,
    "Paused turn",
  );
  const routing = await resolveConversationRouting(options.app, {
    conversationId: payload.conversationId,
  });
  const pausedTurn = await getTurnRecord(
    options.app,
    payload.conversationId,
    payload.turnId,
  );
  const target = resolveSlackReplyTarget({
    destination,
    location: routing?.location,
    source: pausedTurn?.source,
  });
  const source = pausedTurn?.source;
  setTags(
    turnTriggerLogContext(
      source?.kind,
      source?.kind === "event" ? [source.eventType] : [],
    ),
  );

  return await resumeSlackTurn({
    app: options.app,
    messageText: "",
    conversationId: payload.conversationId,
    turnId: payload.turnId,
    traceContext: payload.traceContext,
    channelId: target.channelId,
    ...(target.threadTs ? { threadTs: target.threadTs } : undefined),
    executeTurn: async (run, saveResult) =>
      await executeTurn(
        options.app,
        options.agentRunner,
        run,
        saveResult,
        createTurnLifecycle(options.app),
      ),
    sendPluginTask: options.sendPluginTask,
    beforeStart: async () => {
      let turn: TurnRecord | undefined;
      try {
        const checkpoint = await loadTurnCheckpoint(options.app, {
          conversationId: payload.conversationId,
          turnId: payload.turnId,
        });
        turn = checkpoint.record;
        if (
          !turn ||
          turn.state !== "paused" ||
          (turn.resumeReason !== "timeout" &&
            turn.resumeReason !== "yield" &&
            turn.resumeReason !== "retry" &&
            turn.resumeReason !== "auth") ||
          turn.version !== payload.expectedVersion
        ) {
          return false;
        }
        const activeTurn = turn;
        const { dispatch, surface } = options.routingContext ?? {};

        const currentState = await getPersistedThreadState(
          options.app,
          payload.conversationId,
        );
        const conversation = coerceThreadConversationState(currentState);
        await hydrateConversationMessages(options.app, {
          conversation,
          conversationId: payload.conversationId,
        });
        const dispatchId = activeTurn.dispatchId ?? dispatch?.id;
        const dispatchUserMessage = dispatchId
          ? conversation.messages.find(
              (message) =>
                message.role === "user" &&
                options.inputMessageIds?.includes(message.id),
            )
          : undefined;
        const userMessage =
          getTurnUserMessage(conversation, payload.turnId) ??
          dispatchUserMessage;
        if (!userMessage) {
          // Never throw out of beforeStart (issue #727); fail the session visibly.
          await failStrandedTurnWithFallback(options.app, {
            conversationId: payload.conversationId,
            errorMessage: `Unable to locate the persisted user message for paused turn "${payload.turnId}"`,
            turn: activeTurn,
          });
          return false;
        }
        const authorization =
          turn.resumeReason === "auth"
            ? await getTurnAuthorization(options.app, turn)
            : undefined;
        if (turn.resumeReason === "auth") {
          if (!authorization) return false;
          const pendingAuth = conversation.processing.pendingAuth;
          if (
            pendingAuth &&
            (pendingAuth.sessionId !== turn.turnId ||
              pendingAuth.actorId !== authorization.actorId ||
              pendingAuth.provider !== authorization.provider ||
              pendingAuth.kind !== authorization.kind ||
              pendingAuth.scope !== authorization.scope ||
              (pendingAuth.kind === "mcp" &&
                pendingAuth.authSessionId !== authorization.authSessionId))
          ) {
            await abandonTurnRecord(options.app, {
              conversationId: payload.conversationId,
              turnId: turn.turnId,
              errorMessage: "Authorization no longer belongs to this request",
            });
            await createTurnLifecycle(options.app).complete({
              conversationId: payload.conversationId,
              createdAtMs: Date.now(),
              outcome: "cancelled",
              turnId: turn.turnId,
            });
            clearPendingAuth(conversation, turn.turnId);
            await persistThreadStateById(options.app, payload.conversationId, {
              conversation,
            });
            return false;
          }
          if (
            !pendingAuth &&
            conversation.processing.activeTurnId !== turn.turnId
          )
            return false;
        } else if (conversation.processing.activeTurnId !== payload.turnId) {
          return false;
        }

        const identity = await resolveResumeExecutionIdentity(options.app, {
          actor: activeTurn.actor,
          conversationId: payload.conversationId,
          routingContext: options.routingContext,
          teamId: destination.teamId,
          userMessage,
        });
        if (!identity) {
          await failStrandedTurnWithFallback(options.app, {
            conversationId: payload.conversationId,
            errorMessage:
              "Unable to rebuild the Slack actor for the paused turn",
            turn: activeTurn,
          });
          return false;
        }
        const { actor, credentialContext } = identity;
        if (
          authorization &&
          (!("userId" in actor) || actor.userId !== authorization.actorId)
        ) {
          throw new Error("Authorization actor does not match the paused Turn");
        }
        if (authorization) {
          await recordAuthorizationCompleted(options.app, {
            conversationId: payload.conversationId,
            ...authorization,
          });
          conversation.processing.activeTurnId = turn.turnId;
          await persistThreadStateById(options.app, payload.conversationId, {
            conversation,
          });
        }

        const locationConfiguration = getLocationConfigurationService(
          options.app,
          destination,
        );
        const sandboxRef = getPersistedSandboxState(currentState);
        const routing = await resolveTurnResumeRouting(options.app, {
          conversationId: payload.conversationId,
          dispatchId,
        });
        const source = routing.source;
        const routingDestination = routing.destination;

        const turnMessages = savedTurnMessages(
          activeTurn,
          await loadTurnStart(
            options.app,
            payload.conversationId,
            payload.turnId,
          ),
        ).map(({ message }) => message);
        const recordDispatchOutcome = async (
          dispatchOutcome: "blocked" | "failed",
        ): Promise<void> => {
          if (!dispatch) {
            return;
          }
          await recordTurnSummary(options.app, {
            conversationId: payload.conversationId,
            destination: routingDestination,
            dispatchId: dispatch.id,
            dispatchOutcome,
            turnId: payload.turnId,
            sliceId: activeTurn.sliceId,
            source,
            state: "failed",
            surface: surface ?? "slack",
          });
        };

        const messageTs = getTurnUserSlackMessageTs(userMessage);
        const instructionActor = instructionActorFor(actor, messageTs);
        return {
          messageText: userMessage.text,
          sliceId: activeTurn.sliceId,
          messageTs,
          inputMessageIds: [userMessage.id],
          initialStatus: latestProgressStatus(turnMessages),
          run: {
            instruction: {
              ...(instructionActor ? { actor: instructionActor } : undefined),
              // Attachment fields come from the turn user message context helper.
              ...getTurnUserReplyAttachmentContext(userMessage),
              // A pause before the first prompt checkpoint saves no prompt,
              // so held input is added again here.
              ...(await withHeldInput(
                options.app,
                {
                  conversation,
                  conversationId: payload.conversationId,
                  turnId: payload.turnId,
                },
                await savedInputInstruction(options.app, {
                  runtime:
                    Boolean(dispatchId) ||
                    isEventConversationMessage(userMessage),
                  requestText: userMessage.meta?.requestText,
                  reviewItemChange: userMessage.meta?.reviewItemChanges?.[0],
                  text: userMessage.text,
                }),
              )),
            },
            // A dispatch reads only history saved for this Turn. Other input
            // must not become part of a system Turn. Other Turns read
            // Conversation history. This keeps queued steering visible.
            history: dispatchId
              ? {
                  messages: activeTurn.piMessages,
                  seqs: activeTurn.piMessageSeqs,
                }
              : await loadConversationProjection(options.app, {
                  conversationId: payload.conversationId,
                }),
            actor,
            // Each slice of an app's Turn sees no person, as the first did.
            // An Event message also has a bot author, but a system Actor.
            ...(!dispatchId &&
            !isEventConversationMessage(userMessage) &&
            userMessage.author?.isBot === true
              ? { actorIsApp: true }
              : undefined),
            credentialContext,
            destination: routingDestination,
            ...(dispatch ? { dispatch } : undefined),
            ...(routing.location ? { location: routing.location } : undefined),
            source,
            ...(surface ? { surface } : undefined),
            toolChannelId:
              authorization?.toolChannelId ?? destination.channelId,
            environment: {
              configuration: authorization?.configuration,
              locationConfiguration,
            },
            ...(runOptions.stopSignal
              ? { signal: runOptions.stopSignal }
              : undefined),
            state: {
              pendingAuth: conversation.processing.pendingAuth,
              sandboxRef,
            },
            durability: {
              drainSteeringMessages:
                runOptions.drainSteeringMessages?.(activeTurn),
              shouldYield: runOptions.shouldYield,
              checkIn: runOptions.checkIn,
              recordPendingAuth: async (nextPendingAuth) => {
                conversation.processing.pendingAuth = nextPendingAuth;
                await persistThreadStateById(
                  options.app,
                  payload.conversationId,
                  {
                    conversation,
                  },
                );
              },
            },
          },
          commitResult: async (reply: AgentRunResult) => {
            await persistCompletedReplyState(options.app, {
              turn: activeTurn,
              reply,
            });
          },
          onFailure: async (error) => {
            await persistFailedReplyState(
              options.app,
              activeTurn,
              error instanceof Error ? error.message : String(error),
            );
            await recordDispatchOutcome("failed");
          },
          onStop: async () => {
            await persistStoppedTurnState(options.app, activeTurn);
          },
          onPostDeliveryCommitFailure: async () => {
            await failTurnRecord(options.app, {
              conversationId: activeTurn.conversationId,
              expectedVersion: activeTurn.version,
              turnId: activeTurn.turnId,
              errorMessage:
                "Continued agent reply was delivered but completion state did not persist",
            });
            await recordDispatchOutcome("failed");
          },
          onAuthPause: async () => {
            await persistAuthPauseTurnState(options.app, {
              sessionId: payload.turnId,
              threadStateId: payload.conversationId,
            });
            await recordDispatchOutcome("blocked");
            logWarn("agent.continue.reparked_for_auth", {
              "app.ai.conversation_id": payload.conversationId,
              "app.ai.session_id": payload.turnId,
            });
          },
          onSuspend: async (resumeVersion) => {
            await options.pausedTurns.wake({
              conversationId: payload.conversationId,
              destination: payload.destination,
              turnId: payload.turnId,
              expectedVersion: resumeVersion,
            });
          },
        };
      } catch (error) {
        if (turn) {
          await failPausedTurnStart(options.app, {
            errorMessage:
              error instanceof Error ? error.message : String(error),
            turn,
          });
        }
        throw error;
      }
    },
  });
}

/** Terminally fail a stranded turn and post the standard visible fallback. */
async function failStrandedTurnWithFallback(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    conversationId: string;
    errorMessage: string;
    turn: TurnRecord;
  },
): Promise<boolean> {
  const failed = await failTurnRecord(app, {
    conversationId: args.conversationId,
    expectedVersion: args.turn.version,
    turnId: args.turn.turnId,
    errorMessage: args.errorMessage,
  });
  if (!failed) return false;
  const currentState = await getPersistedThreadState(app, args.conversationId);
  const conversation = coerceThreadConversationState(currentState);
  await hydrateConversationMessages(app, {
    conversation,
    conversationId: args.conversationId,
  });
  markTurnFailed({
    conversation,
    nowMs: Date.now(),
    sessionId: failed.turnId,
    userMessageId: getTurnUserMessage(conversation, failed.turnId)?.id,
    markConversationMessage,
  });
  await persistThreadStateById(app, args.conversationId, { conversation });

  const eventName = "agent.turn.stranded_session.failed";
  const eventId = logException(new Error(args.errorMessage), eventName, {
    "app.ai.conversation_id": args.conversationId,
    "app.ai.session_id": failed.turnId,
  });
  // Record the failure in history so the next turn knows about it.
  await createTurnLifecycle(app).fail({
    conversationId: args.conversationId,
    createdAtMs: Date.now(),
    ...(eventId ? { eventId } : undefined),
    failureCode: "agent_run_failed",
    turnId: failed.turnId,
  });
  let replyAttribution: ReplyAttribution | undefined;
  if (failed.dispatchId) {
    // The dispatch record owns the routing of a dispatch Conversation. Its
    // Conversation has no Slack session Source.
    const dispatch = await getDispatchRecord(app, failed.dispatchId);
    await recordTurnSummary(app, {
      conversationId: args.conversationId,
      destination: dispatch?.destination,
      dispatchId: failed.dispatchId,
      dispatchOutcome: "failed",
      turnId: failed.turnId,
      sliceId: failed.sliceId,
      source: dispatch?.source,
      state: "failed",
      surface: failed.surface,
    });
    // A dispatch whose record is gone has no known outputs.
    if (
      !dispatch ||
      !postsRunNotices(buildDispatchRoutingContext(dispatch).dispatch)
    ) {
      return true;
    }
    replyAttribution = dispatch.replyAttribution;
  }
  let routing: TurnResumeRouting;
  try {
    routing = await resolveTurnResumeRouting(app, {
      conversationId: args.conversationId,
      dispatchId: failed.dispatchId,
    });
  } catch (error) {
    logException(error, "agent.turn.stranded_session.routing_unavailable", {
      "app.ai.conversation_id": args.conversationId,
      "app.ai.session_id": failed.turnId,
    });
    return true;
  }
  const target = resolveSlackReplyTarget({
    destination: requireSlackDestination(
      routing.destination,
      "Stranded paused turn",
    ),
    location: routing.location,
    source: failed.source,
  });
  await sendSlackReply(app, {
    ...target,
    conversationId: args.conversationId,
    replyAttribution,
    text: buildTurnFailureResponse(
      app,
      requireTurnFailureEventId(eventId, eventName),
    ),
  });
  return true;
}

const LOST_WORKER_FAILURE =
  "Turn lost its worker before reaching a safe boundary";

/** Resume the first valid paused Slack session for an idle conversation. */
export async function runNextPausedTurn(
  conversationId: string,
  options: PausedTurnOptions,
  runOptions: PausedTurnRunOptions = {},
): Promise<boolean> {
  return withLogContext({ conversationId }, () =>
    runNextPausedTurnInContext(conversationId, options, runOptions),
  );
}

async function runNextPausedTurnInContext(
  conversationId: string,
  options: PausedTurnOptions,
  runOptions: PausedTurnRunOptions,
): Promise<boolean> {
  let summaries = await listTurnSummaries(options.app, conversationId);
  const persisted = await getPersistedThreadState(options.app, conversationId);
  const conversation = coerceThreadConversationState(persisted);
  await hydrateConversationMessages(options.app, {
    conversation,
    conversationId,
  });
  const newest = summaries[0];

  // SQL can already report completion while Redis still contains a running
  // cursor for the same turn. Inspect both before deciding recovery is done.
  const running = newest
    ? await getTurnRecord(options.app, conversationId, newest.turnId)
    : undefined;
  let resumedTurnId: string | undefined;
  if (running?.state === "running") {
    if (turnHasReply(conversation, running.turnId)) {
      const acceptedReply = [...conversation.messages]
        .reverse()
        .find(
          (message) =>
            message.role === "assistant" &&
            message.id.startsWith(`${running.turnId}:assistant:`),
        );
      const completed = await completeTurnRecord(options.app, {
        conversationId,
        expectedVersion: running.version,
        resultMessageId: acceptedReply?.meta?.slackTs,
        turnId: running.turnId,
      });
      if (!completed) return false;
      markTurnCompleted({
        conversation,
        nowMs: Date.now(),
        sessionId: running.turnId,
      });
      await persistThreadStateById(options.app, conversationId, {
        conversation,
      });
      return false;
    }

    // An expired lease means the worker stopped checking in. Its process may
    // be dead or blocked, and recovery cannot tell which. Resume the turn once
    // from its last save. A second loss fails the turn, so one bad turn cannot
    // block one instance after another.
    if (
      !(await pauseLostWorkerTurn(
        options.app,
        running,
        options.app.config.bot.maxSlicesPerTurn,
      ))
    ) {
      await failStrandedTurnWithFallback(options.app, {
        conversationId,
        errorMessage: LOST_WORKER_FAILURE,
        turn: running,
      });
      return false;
    }
    resumedTurnId = running.turnId;
    summaries = await listTurnSummaries(options.app, conversationId);
  }

  /* oxlint-disable no-await-in-loop -- Run the first paused Turn that can resume, and stop there. */
  for (const summary of summaries) {
    if (!isPausedTurn(summary)) {
      continue;
    }
    // Recovery runs the resumed turn right away. If a later wake still finds
    // the resume message, the resumed run lost its worker before it saved.
    if (summary.turnId !== resumedTurnId && summary.resumeReason === "retry") {
      const turn = await getTurnRecord(
        options.app,
        conversationId,
        summary.turnId,
      );
      if (turn && lostWorkerBeforeFirstSave(turn)) {
        await failStrandedTurnWithFallback(options.app, {
          conversationId,
          errorMessage: LOST_WORKER_FAILURE,
          turn,
        });
        continue;
      }
    }

    const request = await getPausedTurnRequest(options.app, {
      conversationId,
      turnId: summary.turnId,
    });
    if (!request) {
      if (summary.resumeReason === "auth") continue;
      await failPausedTurn(options.app, {
        conversationId,
        summary,
        errorMessage: "Awaiting paused-turn metadata could not be materialized",
      });
      continue;
    }

    if (await runPausedTurn(request, options, runOptions)) {
      return true;
    }

    await failPausedTurn(options.app, {
      conversationId,
      expectedVersion: request.expectedVersion,
      summary,
      errorMessage: "Awaiting paused turn was stale before it could run",
    });
  }
  /* oxlint-enable no-await-in-loop */

  return false;
}
