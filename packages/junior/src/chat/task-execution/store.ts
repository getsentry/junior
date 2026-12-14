import type { AppContext } from "@/app/context-types";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { StateAdapter } from "chat";
import { logException } from "@/chat/logging";
import type { ThreadStore } from "@/threads/store";
import { hasInput } from "@/core/turn/inbox";
import { createEngineContext } from "@/turn-steps/engine-context";
import {
  compat__coreTurnOpen,
  compat__whileCoreIdle,
} from "./compat__core-exclusion";
import { compat__isMessageHandled } from "@/turn-steps/compat__provider-default-messages";
import {
  compat__engineFor,
  type TurnEngine,
} from "@/chat/configuration/compat__turn-engine";
import {
  appendCoreInboundMessage,
  appendExclusiveCoreInboundMessage,
} from "@/turn-steps/ingress";
import { THREAD_QUEUE_SCHEMA_VERSION, type ThreadWorkQueue } from "./queue";
import * as workState from "./state";

export type { BeforeWorkStops, RenderInboundText } from "./state";
export {
  CONVERSATION_ACTIVE_INDEX_KEY,
  CONVERSATION_BY_ACTIVITY_INDEX_KEY,
  THREAD_WORK_CHECK_IN_INTERVAL_MS,
  THREAD_WORK_LEASE_TTL_MS,
  THREAD_WORK_MAX_DELIVERY_ATTEMPTS,
  THREAD_WORK_MAX_RETRIES,
  THREAD_WORK_STALE_ENQUEUE_MS,
  countPendingThreadMessages,
  hasThreadStop,
  hasRunnableThreadWork,
  isFinalAttempt,
  isInvalidThreadRecordError,
  moveIdleThreadDestination,
  releaseInboundMessage,
  withIdleThread,
  type AgentInput,
  type AttemptFailure,
  type AppendAndEnqueueInboundMessageResult,
  type AppendInboundMessageResult,
  type CompleteThreadStopResult,
  type ThreadExecutionState,
  type ThreadExecution,
  type ThreadStop,
  type ThreadWorkLease,
  type ThreadWorkState,
  type ExecutionStatus,
  type InboundMessage,
  type InboundMessageDelivery,
  type Lease,
  type RequestThreadWorkResult,
  type Source,
  type StartThreadWorkAcquired,
  type StartThreadWorkActive,
  type StartThreadWorkNoWork,
  type StartThreadWorkResult,
  type StopThreadWorkResult,
} from "@/chat/task-execution/state";
import type {
  AppendAndEnqueueExclusiveInboundMessageResult,
  AppendAndEnqueueInboundMessageResult,
  AppendExclusiveInboundMessageResult,
  ThreadExecutionState,
  InboundMessage,
} from "@/chat/task-execution/state";
import {
  THREAD_WORK_STALE_ENQUEUE_MS,
  hasRunnableThreadWork,
} from "@/chat/task-execution/state";

interface MetadataOptions {
  conversationStore?: ThreadStore | undefined;
  state: StateAdapter;
}

export type EnsureThreadWakeResult =
  | {
      queueMessageId?: string | undefined;
      status: "enqueued";
    }
  | {
      status: "already_enqueued" | "lease_active" | "no_work";
    };

function metadataStore(
  app: Pick<AppContext, "stores">,
  options: MetadataOptions,
): ThreadStore {
  return options.conversationStore ?? app.stores.conversations;
}

function duplicateInboundNudgeIdempotencyKey(
  message: InboundMessage,
  nowMs: number,
): string {
  return `duplicate:${message.conversationId}:${message.inboundMessageId}:${nowMs}`;
}

function hasRecentEnqueueMarker(
  conversation: ThreadExecutionState,
  nowMs: number,
): boolean {
  const lastEnqueuedAtMs = conversation.execution.lastEnqueuedAtMs;
  return (
    typeof lastEnqueuedAtMs === "number" &&
    lastEnqueuedAtMs + THREAD_WORK_STALE_ENQUEUE_MS > nowMs
  );
}

function now(): number {
  return Date.now();
}

async function recordExecutionMetadata(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    state: StateAdapter;
  },
): Promise<void> {
  const conversation = await workState.getThread({
    conversationId: args.conversationId,
    state: args.state,
  });
  if (!conversation) {
    return;
  }
  await metadataStore(app, args).recordExecution({
    channelName: conversation.channelName,
    conversationId: conversation.conversationId,
    createdAtMs: conversation.createdAtMs,
    destination: conversation.destination,
    execution: {
      lastCheckpointAtMs: conversation.execution.lastCheckpointAtMs,
      lastEnqueuedAtMs: conversation.execution.lastEnqueuedAtMs,
      runId: conversation.execution.runId,
      status: conversation.execution.status,
      updatedAtMs: conversation.execution.updatedAtMs,
    },
    lastActivityAtMs: conversation.lastActivityAtMs,
    metrics: null,
    actor: conversation.actor,
    source: conversation.source,
    title: conversation.title,
    updatedAtMs: conversation.updatedAtMs,
  });
}

export async function getThread(args: {
  conversationId: string;
  state: StateAdapter;
}) {
  return await workState.getThread(args);
}

export async function getThreadWorkState(args: {
  conversationId: string;
  state: StateAdapter;
}) {
  return await workState.getThreadWorkState(args);
}

export async function getThreadWorkStates(
  app: Pick<AppContext, "config" | "state">,
  conversationIds: readonly string[],
) {
  return await workState.getThreadWorkStates(app, conversationIds);
}

export async function recordThreadRetry(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    beforeWorkStops?: workState.BeforeWorkStops | undefined;
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    leaseToken: string;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.recordThreadRetry(args);
  await recordExecutionMetadata(app, args);
  return result;
}

export async function ensureThreadWake(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    delayMs?: number | undefined;
    idempotencyKey: string;
    ignoreEnqueueMarker?: true | undefined;
    nowMs?: number;
    queue: ThreadWorkQueue;
    replaceExistingWake?: true | undefined;
    state: StateAdapter;
  },
): Promise<EnsureThreadWakeResult> {
  const nowMs = args.nowMs ?? now();
  const conversation = await workState.getThread({
    conversationId: args.conversationId,
    state: args.state,
  });
  if (!conversation || !hasRunnableThreadWork(conversation)) {
    return { status: "no_work" };
  }
  if (
    args.replaceExistingWake !== true &&
    conversation.execution.lease &&
    conversation.execution.lease.expiresAtMs > nowMs
  ) {
    return { status: "lease_active" };
  }
  if (
    args.ignoreEnqueueMarker !== true &&
    args.replaceExistingWake !== true &&
    hasRecentEnqueueMarker(conversation, nowMs)
  ) {
    return { status: "already_enqueued" };
  }

  const queueResult = await args.queue.send(
    {
      schemaVersion: THREAD_QUEUE_SCHEMA_VERSION,
      conversationId: args.conversationId,
    },
    {
      delayMs: args.delayMs,
      idempotencyKey: args.idempotencyKey,
    },
  );
  await markThreadWorkEnqueued(app, {
    conversationId: args.conversationId,
    conversationStore: args.conversationStore,
    nowMs,
    state: args.state,
  });
  return { status: "enqueued", queueMessageId: queueResult?.messageId };
}

export async function appendInboundMessage(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  args: {
    message: InboundMessage;
    conversationStore?: ThreadStore;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.appendInboundMessage({
    ...args,
  });
  await recordExecutionMetadata(app, {
    conversationId: args.message.conversationId,
    conversationStore: args.conversationStore,
    state: args.state,
  });
  return result;
}

export async function claimInboundMessage(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    message: workState.InboundMessageClaim;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.claimInboundMessage(args);
  if (result.status === "claimed") {
    try {
      await recordExecutionMetadata(app, {
        conversationId: args.message.conversationId,
        conversationStore: args.conversationStore,
        state: args.state,
      });
    } catch (error) {
      await workState.releaseInboundMessage({
        message: args.message,
        state: args.state,
      });
      throw error;
    }
  }
  return result;
}

async function enqueueAfterAppend(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    appendResult: AppendExclusiveInboundMessageResult;
    message: InboundMessage;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    queue: ThreadWorkQueue;
    queueDelayMs?: number;
    replaceExistingWake?: true;
    state: StateAdapter;
  },
): Promise<AppendAndEnqueueExclusiveInboundMessageResult> {
  const nowMs = args.nowMs ?? now();
  const appendResult = args.appendResult;
  if (appendResult.status === "active") return appendResult;
  let idempotencyKey = args.message.inboundMessageId;
  if (appendResult.status === "duplicate") {
    const conversation = await workState.getThread({
      conversationId: args.message.conversationId,
      state: args.state,
    });
    if (!conversation) {
      return appendResult;
    }
    if (hasRecentEnqueueMarker(conversation, nowMs)) {
      await recordExecutionMetadata(app, {
        conversationId: args.message.conversationId,
        conversationStore: args.conversationStore,
        state: args.state,
      });
      return appendResult;
    }
    const duplicateStillPending = conversation.execution.pendingMessages.some(
      (message) => message.inboundMessageId === args.message.inboundMessageId,
    );
    if (!duplicateStillPending) {
      await recordExecutionMetadata(app, {
        conversationId: args.message.conversationId,
        conversationStore: args.conversationStore,
        state: args.state,
      });
      return appendResult;
    }
    idempotencyKey = duplicateInboundNudgeIdempotencyKey(args.message, nowMs);
  }
  const wake = await ensureThreadWake(app, {
    conversationId: args.message.conversationId,
    conversationStore: args.conversationStore,
    delayMs: args.queueDelayMs,
    idempotencyKey,
    ignoreEnqueueMarker: args.message.source === "event" ? undefined : true,
    nowMs,
    queue: args.queue,
    replaceExistingWake: args.replaceExistingWake,
    state: args.state,
  });
  if (wake.status !== "enqueued") {
    await recordExecutionMetadata(app, {
      conversationId: args.message.conversationId,
      conversationStore: args.conversationStore,
      state: args.state,
    });
  }
  return {
    ...appendResult,
    ...(wake.status === "enqueued"
      ? { queueMessageId: wake.queueMessageId }
      : undefined),
  };
}

export async function isInboundMessageSaved(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    inboundMessageId: string;
    messageId: string;
    state: StateAdapter;
  },
): Promise<boolean> {
  const work = await getThreadWorkState({
    conversationId: args.conversationId,
    state: args.state,
  });
  if (work?.execution.inboundMessageIds.includes(args.inboundMessageId)) {
    return true;
  }
  return (
    (await hasInput(createEngineContext(app), {
      conversationId: args.conversationId,
      idempotencyKey: args.inboundMessageId,
    })) ||
    (await compat__isMessageHandled(app, args.conversationId, args.messageId))
  );
}

async function inputEngine(
  app: Pick<AppContext, "config" | "sql">,
  args: { message: InboundMessage; turnEngine?: TurnEngine | undefined },
): Promise<TurnEngine> {
  return (
    args.turnEngine ??
    (await compat__engineFor(app, args.message.conversationId, {
      destination: args.message.destination,
    }))
  );
}

export async function appendAndEnqueueInboundMessage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    message: InboundMessage;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    queue: ThreadWorkQueue;
    queueDelayMs?: number;
    renderText?: workState.RenderInboundText;
    replaceExistingWake?: true;

    slackBotUserId?: string | undefined;
    slackReceipt?: true;
    state: StateAdapter;
    turnEngine?: TurnEngine;
  },
): Promise<AppendAndEnqueueInboundMessageResult> {
  if ((await inputEngine(app, args)) === "core") {
    return await appendCoreInboundMessage(app, args.message, {
      conversationStore: metadataStore(app, args),
      slackBotUserId: args.slackBotUserId,
      ...(args.slackReceipt ? { slackReceipt: true } : undefined),
    });
  }
  const nowMs = args.nowMs ?? now();
  const result = await enqueueAfterAppend(app, {
    ...args,
    appendResult: await workState.appendInboundMessage({
      message: args.message,
      nowMs,
      renderText: args.renderText,
      state: args.state,
    }),
    nowMs,
  });
  if (result.status === "active") {
    throw new Error("Non-exclusive mailbox enqueue returned active");
  }
  return result;
}

export async function appendAndEnqueueExclusiveInboundMessage(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    message: InboundMessage;
    conversationStore?: ThreadStore;
    nowMs?: number;
    queue: ThreadWorkQueue;
    replaceExistingWake?: true;
    state: StateAdapter;
  },
): Promise<AppendAndEnqueueExclusiveInboundMessageResult> {
  if ((await inputEngine(app, args)) === "core") {
    return await appendExclusiveCoreInboundMessage(app, args.message, {
      conversationStore: metadataStore(app, args),
    });
  }
  const nowMs = args.nowMs ?? now();
  return await enqueueAfterAppend(app, {
    ...args,
    appendResult: await workState.appendExclusiveInboundMessage({
      message: args.message,
      nowMs,
      state: args.state,
    }),
    nowMs,
  });
}

export async function stopThreadWork(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    onStopSaved?: () => void;
    sentAtOrBeforeMs?: number | undefined;
    state: StateAdapter;
  },
) {
  const result = await workState.stopThreadWork(args);
  if (result.status === "requested") {
    args.onStopSaved?.();
    await recordExecutionMetadata(app, args);
  }
  return result;
}

export async function completeThreadStop(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    leaseToken: string;
    nowMs?: number;
    runId: string;
    state: StateAdapter;
  },
) {
  const result = await workState.completeThreadStop(args);
  if (result.status === "cleared") {
    await recordExecutionMetadata(app, args);
  }
  return result;
}

export async function clearConsumedThreadWake(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.clearConsumedThreadWake(args);
  if (result) {
    await recordExecutionMetadata(app, args);
  }
  return result;
}

export async function requestThreadWork(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    destination: InboundMessage["destination"];
    conversationStore?: ThreadStore;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.requestThreadWork(args);
  await recordExecutionMetadata(app, {
    conversationId: args.conversationId,
    conversationStore: args.conversationStore,
    state: args.state,
  });
  return result;
}

export async function recordThreadActivity(
  app: Pick<AppContext, "config" | "stores">,
  args: Parameters<ThreadStore["recordActivity"]>[0] & {
    conversationStore?: ThreadStore;
    state: StateAdapter;
  },
) {
  await workState.recordThreadActivity(args);
  await recordExecutionMetadata(app, {
    conversationId: args.conversationId,
    conversationStore: args.conversationStore,
    state: args.state,
  });
}

async function markThreadWorkEnqueued(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  await workState.markThreadWorkEnqueued(args);
  await recordExecutionMetadata(app, args);
}

export async function startThreadWork(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.startThreadWork({
    ...args,
    whileOtherEngineIdle: compat__whileCoreIdle(app, args.conversationId),
  });
  await recordExecutionMetadata(app, args);
  return result;
}

export async function checkInThreadWork(args: {
  conversationId: string;
  leaseToken: string;
  nowMs?: number;
  state: StateAdapter;
}) {
  return await workState.checkInThreadWork(args);
}

export async function drainThreadMailbox(
  app: Pick<AppContext, "config" | "stores">,
  args: Parameters<typeof workState.drainThreadMailbox>[0] & {
    conversationStore?: ThreadStore | undefined;
    state: StateAdapter;
  },
) {
  const result = await workState.drainThreadMailbox(args);
  if (result.changed) {
    await recordExecutionMetadata(app, args);
  }
  return result.messages;
}

export async function claimThreadAttempt(args: {
  conversationId: string;
  inboundMessageIds: readonly string[];
  leaseToken: string;
  nowMs?: number;
  state: StateAdapter;
}): Promise<workState.ClaimThreadAttemptResult> {
  return await workState.claimThreadAttempt(args);
}

export async function ackMessages(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    inboundMessageIds: string[];
    leaseToken: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.ackMessages(args);
  await recordExecutionMetadata(app, args);
  return result;
}

export async function cancelHumanFacingPendingMessages(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    inboundMessageIds?: readonly string[];
    receivedBeforeMs?: number;
    conversationStore?: ThreadStore;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.cancelHumanFacingPendingMessages(args);
  if (result.cancelledInboundMessageIds.length > 0) {
    await recordExecutionMetadata(app, args);
  }
  return result;
}

export async function dropPendingMessages(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    inboundMessageIds: readonly string[];
    conversationStore?: ThreadStore;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const dropped = await workState.dropPendingMessages(args);
  if (dropped.length > 0) {
    await recordExecutionMetadata(app, args);
  }
  return dropped;
}

export async function takePendingEventMessages(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore;
    nowMs?: number;
    state: StateAdapter;
  },
): Promise<InboundMessage[]> {
  const taken = await workState.takePendingEventMessages(args);
  if (taken.length > 0) {
    await recordExecutionMetadata(app, args);
  }
  return taken;
}

export async function steerWebPendingMessages(args: {
  authorIds: readonly string[];
  conversationId: string;
  inboundMessageIds: readonly string[];
  nowMs?: number;
  state: StateAdapter;
}) {
  return await workState.steerWebPendingMessages(args);
}

export async function requestAnotherSlice(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    destination: InboundMessage["destination"];
    leaseToken: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.requestAnotherSlice(args);
  await recordExecutionMetadata(app, args);
  return result;
}

export async function beginThreadResume(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    leaseToken: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.beginThreadResume(args);
  if (result) {
    await recordExecutionMetadata(app, args);
  }
  return result;
}

export async function releaseThreadWork(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    leaseToken: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.releaseThreadWork(args);
  await recordExecutionMetadata(app, args);
  return result;
}

export async function completeThreadWork(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    leaseToken: string;
    madeProgress?: boolean;
    conversationStore?: ThreadStore | undefined;
    getSlackAdapter?: (() => SlackAdapter) | undefined;
    nowMs?: number;
    resumeIfStopped?: boolean;
    state: StateAdapter;
  },
) {
  const result = await workState.completeThreadWork(args);
  await recordExecutionMetadata(app, args);
  if (result !== "lost_lease") await runDeferredMove(app, args);
  return result;
}

export async function deferThreadMove(
  app: Pick<AppContext, "sql">,
  args: { conversationId: string; move: unknown; state: StateAdapter },
) {
  return await workState.deferThreadMove({
    ...args,
    otherEngineHolds: () => compat__coreTurnOpen(app, args.conversationId),
  });
}

export async function runDeferredMove(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    getSlackAdapter?: (() => SlackAdapter) | undefined;
    state: StateAdapter;
  },
): Promise<void> {
  const move = await workState.takeDeferredThreadMove({
    ...args,
    otherEngineHolds: () => compat__coreTurnOpen(app, args.conversationId),
  });
  if (move === undefined) return;
  try {
    const { continueDeferredSlackClick } =
      await import("@/chat/ingress/slack-thread-unfurl");
    await continueDeferredSlackClick(app, move, args.getSlackAdapter);
  } catch (error) {
    logException(error, "slack.continue_here.deferred.failed", {
      "gen_ai.conversation.id": args.conversationId,
    });
  }
}

export async function recordAttemptFailure(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    inboundMessageIds: string[];
    leaseToken: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.recordAttemptFailure(args);
  if (result.status === "recorded") {
    await recordExecutionMetadata(app, args);
  }
  return result;
}

export async function deadLetterAttempt(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    leaseToken: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.deadLetterAttempt(args);
  await recordExecutionMetadata(app, args);
  return result;
}

export async function clearExpiredThreadLease(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    beforeWorkStops?: workState.BeforeWorkStops | undefined;
    conversationId: string;
    conversationStore?: ThreadStore;
    nowMs?: number;
    state: StateAdapter;
  },
) {
  const result = await workState.clearExpiredThreadLease(args);
  await recordExecutionMetadata(app, args);
  return result;
}

export async function pruneActiveThread(
  app: Pick<AppContext, "plugins" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    state: StateAdapter;
  },
): Promise<void> {
  await workState.pruneActiveThread({
    ...args,
    beforeLostPrune: async () =>
      await metadataStore(app, args).failLostExecution({
        conversationId: args.conversationId,
      }),
  });
}

export async function listActiveThreadIds(args: {
  limit?: number;
  staleBeforeMs?: number;
  state: StateAdapter;
}) {
  return await workState.listActiveThreadIds(args);
}

export async function listThreadsByActivity(args: {
  limit?: number;
  state: StateAdapter;
}) {
  return await workState.listThreadsByActivity(args);
}
