import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import * as z from "zod";
import { linkAutomationRunThread } from "@/automations/execution-stats";
import type { ThreadStore } from "@/threads/store";
import { credentialContextForActor } from "@/chat/credentials/context";
import { resolveActorIdentityId } from "@/chat/identities/actor";
import { logWarn } from "@/chat/logging";
import {
  getThreadTurnBoundaryError,
  isCooperativeTurnYieldError,
  isTurnInputCommitLostError,
  TurnInputCommitLostError,
} from "@/chat/runtime/turn";
import {
  getTurnRecord,
  listTurnSummaries,
  recordTurnSummary,
} from "@/chat/task-execution/checkpoint";
import {
  AuthorizationFlowDisabledError,
  missingAuthorizationReason,
} from "@/chat/services/auth-pause";
import { PluginCredentialFailureError } from "@/chat/services/plugin-auth-orchestration";
import {
  appendAndEnqueueInboundMessage,
  type InboundMessage,
} from "@/chat/task-execution/store";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type {
  ThreadWorkerContext,
  ThreadWorkerResult,
} from "@/chat/task-execution/worker";
import {
  claimDispatchMailboxAppend,
  confirmDispatchMailboxAppend,
  getDispatchThreadId,
  getDispatchIdForThread,
  getDispatchInputMessageId,
  getDispatchRecord,
  getDispatchTurnId,
  isTerminalDispatchStatus,
  markDispatchAwaitingResume,
  markDispatchBlocked,
  markDispatchCompleted,
  markDispatchFailed,
  markDispatchRunning,
} from "./store";
import type {
  DispatchRecord,
  DispatchTurnContext,
  DispatchTurnResult,
} from "./types";

const agentDispatchMailboxMetadataSchema = z
  .object({
    dispatchId: z.string().min(1),
    kind: z.literal("agent_dispatch"),
  })
  .strict();

export const AGENT_DISPATCH_MAX_AGE_MS = 24 * 60 * 60 * 1000;

type DispatchRoutingContext = Pick<
  DispatchTurnContext,
  "credentialContext" | "dispatch" | "surface"
> & { actor: DispatchRecord["actor"] };

function isAutomationRun(dispatch: Pick<DispatchRecord, "source">): boolean {
  return (
    dispatch.source.kind === "scheduled_automation" ||
    dispatch.source.kind === "event_automation"
  );
}

export function buildDispatchRoutingContext(
  dispatch: DispatchRecord,
): DispatchRoutingContext {
  return {
    actor: dispatch.actor,
    credentialContext: credentialContextForActor(
      dispatch.actor,
      dispatch.credentialSubject,
    ),
    dispatch: {
      actor: dispatch.actor,
      id: dispatch.id,
      metadata: dispatch.metadata,
      plugin: dispatch.plugin,
      replyAttribution: dispatch.replyAttribution,
      outcomes: dispatch.outcomes,
      ...(dispatch.skill ? { skill: dispatch.skill } : undefined),
      ...(isAutomationRun(dispatch) ? { declaresResult: true } : undefined),
    },
    surface: "api",
  };
}

interface EnqueueAgentDispatchOptions {
  conversationStore?: ThreadStore;
  nowMs?: number;
  queue: ThreadWorkQueue;
  state?: StateAdapter;
}

export interface AgentDispatchThreadWorkerOptions {
  resumeTurn: (
    dispatch: DispatchRecord,
    hooks: {
      shouldYield?: () => boolean;
      checkIn?: () => Promise<boolean>;
    },
  ) => Promise<void>;
  runTurn: (
    dispatch: DispatchRecord,
    hooks: {
      ack: () => Promise<void>;
      shouldYield?: () => boolean;
      checkIn?: () => Promise<boolean>;
    },
  ) => Promise<DispatchTurnResult | undefined>;
}

export function buildAgentDispatchInboundMessage(
  dispatch: DispatchRecord,
  nowMs = Date.now(),
  authorIdentityId?: string,
): InboundMessage {
  return {
    conversationId: getDispatchThreadId(dispatch),
    createdAtMs: dispatch.createdAtMs,
    delivery: "defer",
    destination: dispatch.destination,
    inboundMessageId: getDispatchInputMessageId(dispatch.id),
    input: {
      text: "[plugin dispatch]",
      ...(authorIdentityId ? { authorIdentityId } : undefined),
      metadata: {
        dispatchId: dispatch.id,
        kind: "agent_dispatch",
      },
    },
    receivedAtMs: nowMs,
    source: "plugin",
  };
}

export async function enqueueAgentDispatch(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  dispatch: DispatchRecord,
  options: EnqueueAgentDispatchOptions,
): Promise<void> {
  const nowMs = options.nowMs ?? Date.now();
  const claimedDispatch = await claimDispatchMailboxAppend(app, dispatch.id);
  if (!claimedDispatch) {
    return;
  }
  const conversationStore =
    options.conversationStore ?? app.stores.conversations;
  const conversationId = getDispatchThreadId(claimedDispatch);
  const destination = claimedDispatch.destination;
  await conversationStore.recordActivity({
    activityAtMs: claimedDispatch.createdAtMs,
    conversationId,
    destination,
    kind: isAutomationRun(claimedDispatch) ? "automation" : "thread",
    nowMs,
    source: "plugin",
    sessionSource: claimedDispatch.source,
    ...(claimedDispatch.title ? { title: claimedDispatch.title } : undefined),
  });
  const source = claimedDispatch.source;
  if (
    (source.kind === "scheduled_automation" ||
      source.kind === "event_automation") &&
    source.automationRunId
  ) {
    await linkAutomationRunThread(app, {
      conversationId,
      runId: source.automationRunId,
    });
  }
  if (destination.platform === "slack" && destination.threadTs) {
    await conversationStore.claimProviderConversation({
      atMs: nowMs,
      conversationId,
      provider: "slack",
      providerDestinationId: destination.channelId,
      providerTenantId: destination.teamId,
      providerConversationId: destination.threadTs,
    });
  }
  await appendAndEnqueueInboundMessage(app, {
    message: buildAgentDispatchInboundMessage(
      claimedDispatch,
      nowMs,
      await resolveActorIdentityId(app, app.sql, claimedDispatch.actor),
    ),
    conversationStore: options.conversationStore,
    nowMs,
    queue: options.queue,
    state: options.state ?? app.state,
  });
  await confirmDispatchMailboxAppend(app, claimedDispatch.id);
}

function dispatchIdFromMessages(
  messages: readonly InboundMessage[],
): string | undefined {
  if (messages.length === 0) {
    return undefined;
  }
  const parsed = messages.map((message) =>
    agentDispatchMailboxMetadataSchema.safeParse(message.input.metadata),
  );
  if (parsed.every((result) => !result.success)) {
    return undefined;
  }
  if (parsed.some((result) => !result.success)) {
    throw new Error("Conversation mailbox mixes dispatch and provider input");
  }
  const ids = new Set(
    parsed.map((result) => {
      if (!result.success) {
        throw new Error("Dispatch mailbox metadata failed validation");
      }
      return result.data.dispatchId;
    }),
  );
  if (ids.size !== 1) {
    throw new Error("Conversation mailbox contains multiple dispatches");
  }
  return ids.values().next().value;
}

export async function resolveAgentDispatchId(
  app: Pick<AppContext, "state">,
  context: ThreadWorkerContext,
): Promise<string | undefined> {
  const mailboxDispatchId = dispatchIdFromMessages(context.attempt.messages);
  if (mailboxDispatchId) {
    return mailboxDispatchId;
  }
  if (context.attempt.messages.length > 0) {
    return undefined;
  }

  const summaries = await listTurnSummaries(app, context.conversationId);
  const activeDispatchIds = new Set(
    summaries
      .filter(
        (summary) =>
          (summary.state === "paused" || summary.state === "running") &&
          Boolean(summary.dispatchId),
      )
      .map((summary) => summary.dispatchId)
      .filter((id): id is string => Boolean(id)),
  );
  if (activeDispatchIds.size > 1) {
    throw new Error(
      `Conversation ${context.conversationId} has multiple active dispatches`,
    );
  }
  const activeDispatchId = activeDispatchIds.values().next().value;
  if (activeDispatchId) {
    return activeDispatchId;
  }
  const durableDispatchIds = new Set(
    summaries
      .map((summary) => summary.dispatchId)
      .filter((id): id is string => Boolean(id)),
  );
  if (durableDispatchIds.size > 1) {
    throw new Error(
      `Conversation ${context.conversationId} has multiple dispatch sessions`,
    );
  }
  const durableDispatchId = durableDispatchIds.values().next().value;
  if (!durableDispatchId) {
    return undefined;
  }
  const dispatch = await getDispatchRecord(app, durableDispatchId);
  return dispatch && !isTerminalDispatchStatus(dispatch.status)
    ? durableDispatchId
    : undefined;
}

async function readDispatchTurnResult(
  app: Pick<AppContext, "sql" | "state" | "stores">,
  dispatch: DispatchRecord,
): Promise<DispatchTurnResult> {
  const conversationId = getDispatchThreadId(dispatch);
  const turnId = getDispatchTurnId(dispatch.id);
  const storedSession = await getTurnRecord(app, conversationId, turnId);
  const summary = (await listTurnSummaries(app, conversationId)).find(
    (candidate) => candidate.turnId === turnId,
  );
  const session = storedSession ?? summary;
  const dispatchOutcome =
    summary?.dispatchOutcome ?? storedSession?.dispatchOutcome;
  const resultMessageTs =
    summary?.resultMessageId ?? storedSession?.resultMessageId;
  const errorMessage = storedSession?.errorMessage;
  if (dispatchOutcome) {
    return {
      ...(errorMessage ? { errorMessage } : undefined),
      outcome: dispatchOutcome,
      ...(resultMessageTs ? { resultMessageTs } : undefined),
    };
  }
  if (resultMessageTs) {
    return {
      outcome: "completed",
      resultMessageTs,
    };
  }
  if (!session || (!storedSession && session.state === "running")) {
    return { outcome: "not_started" };
  }
  switch (session.state) {
    case "paused":
      return { outcome: "awaiting_resume" };
    case "running":
      return { outcome: "still_running" };
    case "completed":
      return { outcome: "completed" };
    case "abandoned":
    case "failed":
      return {
        ...(errorMessage ? { errorMessage } : undefined),
        outcome: "retryable",
      };
  }
}

async function projectDispatchTurnResult(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  dispatchId: string,
  result: Exclude<
    DispatchTurnResult,
    { outcome: "retryable" | "still_running" }
  >,
): Promise<void> {
  switch (result.outcome) {
    case "awaiting_resume":
      await markDispatchAwaitingResume(app, dispatchId);
      break;
    case "blocked":
      await markDispatchBlocked(
        app,
        dispatchId,
        result.errorMessage ??
          "Dispatch requires authorization that is unavailable for background work",
        result.resultMessageTs,
      );
      break;
    case "failed":
      await markDispatchFailed(
        app,
        dispatchId,
        result.errorMessage ?? "Agent turn failed",
        result.resultMessageTs,
      );
      break;
    case "completed":
      await markDispatchCompleted(app, dispatchId, result.resultMessageTs);
      break;
    case "not_started":
      await markDispatchFailed(
        app,
        dispatchId,
        "Dispatch turn record is missing",
      );
      break;
  }
}

function getDispatchBlockingError(
  error: unknown,
): AuthorizationFlowDisabledError | PluginCredentialFailureError | undefined {
  const cause = getThreadTurnBoundaryError(error)?.cause ?? error;
  return cause instanceof AuthorizationFlowDisabledError ||
    cause instanceof PluginCredentialFailureError
    ? cause
    : undefined;
}

async function persistBlockedDispatchTurn(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  dispatch: DispatchRecord,
  error: AuthorizationFlowDisabledError | PluginCredentialFailureError,
): Promise<void> {
  const conversationId = getDispatchThreadId(dispatch);
  const sessionId = getDispatchTurnId(dispatch.id);
  const session = await getTurnRecord(app, conversationId, sessionId);
  await recordTurnSummary(app, {
    actor: dispatch.actor,
    conversationId,
    destination: dispatch.destination,
    dispatchId: dispatch.id,
    dispatchOutcome: "blocked",
    turnId: sessionId,
    sliceId: session?.sliceId ?? 1,
    source: dispatch.source,
    state: "failed",
    surface: "api",
  });
  await markDispatchBlocked(
    app,
    dispatch.id,
    error instanceof AuthorizationFlowDisabledError
      ? missingAuthorizationReason(error.provider, {
          personCredentials: Boolean(dispatch.credentialSubject),
        })
      : error.message,
  );
}

export function createAgentDispatchThreadWorker(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state" | "stores">,
  options: AgentDispatchThreadWorkerOptions,
): (
  context: ThreadWorkerContext,
  dispatchId: string,
) => Promise<ThreadWorkerResult> {
  return async (context, dispatchId) => {
    const dispatch = await getDispatchRecord(app, dispatchId);
    if (!dispatch) {
      throw new Error(`Dispatch record is missing for ${dispatchId}`);
    }
    const expectedConversationId = getDispatchThreadId(dispatch);
    if (context.conversationId !== expectedConversationId) {
      throw new Error(
        `Dispatch ${dispatch.id} belongs to ${expectedConversationId}, not ${context.conversationId}`,
      );
    }
    if (
      !context.destination ||
      context.destination.platform !== dispatch.destination.platform ||
      context.destination.teamId !== dispatch.destination.teamId ||
      context.destination.channelId !== dispatch.destination.channelId
    ) {
      throw new Error(
        `Dispatch ${dispatch.id} destination does not match its conversation lease`,
      );
    }

    let acknowledged = context.attempt.messages.length === 0;
    const acknowledge = async (): Promise<void> => {
      if (acknowledged) {
        return;
      }
      try {
        await context.attempt.ack();
      } catch {
        throw new TurnInputCommitLostError(
          `Conversation work lease lost before dispatch inbox ack for ${context.conversationId}`,
        );
      }
      acknowledged = true;
    };
    if (isTerminalDispatchStatus(dispatch.status)) {
      await acknowledge();
      return { status: "completed" };
    }
    const durableResult = await readDispatchTurnResult(app, dispatch);
    if (
      durableResult.outcome === "blocked" ||
      durableResult.outcome === "completed" ||
      durableResult.outcome === "failed"
    ) {
      await projectDispatchTurnResult(app, dispatch.id, durableResult);
      await acknowledge();
      return { status: "completed" };
    }
    if (Date.now() - dispatch.createdAtMs > AGENT_DISPATCH_MAX_AGE_MS) {
      await markDispatchFailed(
        app,
        dispatch.id,
        "Dispatch exceeded its maximum processing age",
      );
      await acknowledge();
      return { status: "completed" };
    }

    const runningDispatch = await markDispatchRunning(app, dispatch.id);
    if (!runningDispatch) {
      throw new Error(`Dispatch record disappeared for ${dispatch.id}`);
    }
    if (isTerminalDispatchStatus(runningDispatch.status)) {
      await acknowledge();
      return { status: "completed" };
    }
    try {
      const resumesDurableTurn =
        durableResult.outcome === "awaiting_resume" ||
        durableResult.outcome === "still_running";
      if (resumesDurableTurn && context.attempt.messages.length > 0) {
        await acknowledge();
      }
      let result: DispatchTurnResult;
      if (resumesDurableTurn) {
        await options.resumeTurn(dispatch, {
          shouldYield: context.shouldYield,
          checkIn: context.checkIn,
        });
        result = await readDispatchTurnResult(app, dispatch);
      } else {
        result =
          (await options.runTurn(dispatch, {
            ack: acknowledge,
            shouldYield: context.shouldYield,
            checkIn: context.checkIn,
          })) ?? (await readDispatchTurnResult(app, dispatch));
      }
      if (result.outcome === "still_running") {
        throw new Error(
          `Dispatch turn ${dispatch.id} is still running after its attempt`,
        );
      }
      if (result.outcome === "retryable") {
        throw new Error(
          result.errorMessage ?? `Dispatch turn ${dispatch.id} failed`,
        );
      }
      await projectDispatchTurnResult(app, dispatch.id, result);
      if (!acknowledged) {
        await acknowledge();
      }
      return result.outcome === "awaiting_resume" && context.shouldYield()
        ? { status: "yielded" }
        : { status: "completed" };
    } catch (error) {
      if (isCooperativeTurnYieldError(error)) {
        await markDispatchAwaitingResume(app, dispatch.id);
        return { status: "yielded" };
      }
      if (isTurnInputCommitLostError(error)) {
        logWarn("agent.dispatch.lost_lease", {
          "app.dispatch.id": dispatch.id,
          "error.type": error.name,
          "exception.message": error.message,
        });
        return { status: "lost_lease" };
      }
      const blockingError = getDispatchBlockingError(error);
      if (blockingError) {
        await persistBlockedDispatchTurn(app, dispatch, blockingError);
        await acknowledge();
        return { status: "completed" };
      }
      if (!context.attempt.isFinalAttempt) {
        throw error;
      }
      await markDispatchFailed(
        app,
        dispatch.id,
        error instanceof Error ? error.message : "Dispatch turn failed",
      );
      await acknowledge();
      return { status: "completed" };
    }
  };
}

export async function failStoppedDispatch(
  app: Pick<AppContext, "config" | "plugins" | "sql" | "state">,
  conversationId: string,
): Promise<void> {
  const dispatchId = getDispatchIdForThread(conversationId);
  if (dispatchId) {
    await markDispatchFailed(
      app,
      dispatchId,
      "Dispatch work stopped after repeated failed attempts.",
    );
  }
}
