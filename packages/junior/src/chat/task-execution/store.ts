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
  moveThreadToFinalDestination,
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

/** Return a persisted conversation record, if one exists. */
export async function getThread(args: {
  conversationId: string;
  state: StateAdapter;
}) {
  return await workState.getThread(args);
}

/** Return a persisted conversation work record, if one exists. */
export async function getThreadWorkState(args: {
  conversationId: string;
  state: StateAdapter;
}) {
  return await workState.getThreadWorkState(args);
}

/** Return the persisted work records of several Conversations in one read. */
export async function getThreadWorkStates(
  app: Pick<AppContext, "config" | "state">,
  conversationIds: readonly string[],
) {
  return await workState.getThreadWorkStates(app, conversationIds);
}

/** Count one failed conversation execution and persist its terminal retry state. */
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

/**
 * Ensure runnable conversation work has one accepted queue wake-up nudge.
 *
 * Ordinary wakes coalesce on a recent accepted marker. A caller can ignore the
 * marker without replacing an active lease. Replacement is only for consumed
 * or known-stale deliveries where another queue nudge must exist.
 */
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

/** Persist one inbound message idempotently in its conversation mailbox. */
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

/**
 * Record an inbound message id that skips the mailbox. When the claim is
 * saved but its metadata write fails, this releases the claim, so a
 * redelivery can claim it again.
 */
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
    // Human input must not wait out an event's queue delay. An active worker
    // still owns the mailbox, so do not replace its wake.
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

/**
 * Whether either Turn engine saved this inbound message, as
 * `appendAndEnqueueInboundMessage` saves it. After a flip of the configured
 * engine, a retry can reach the engine that did not save it.
 */
export async function isInboundMessageSaved(
  app: Pick<AppContext, "config" | "queue" | "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    inboundMessageId: string;
    /** The Slack message's id, which a request that core answered keeps. */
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
  // Core ingress answers some requests with no input, as handled Messages.
  return (
    (await hasInput(createEngineContext(app), {
      conversationId: args.conversationId,
      idempotencyKey: args.inboundMessageId,
    })) ||
    (await compat__isMessageHandled(app, args.conversationId, args.messageId))
  );
}

// Compat: the engine of the input's Conversation, as its root's Space or
// channel sets it.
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

/**
 * Persist inbound work and ensure a worker wake-up. On the core Turn engine,
 * append it as a core input instead.
 */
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
    /** Render the message text under the mailbox lock. */
    renderText?: workState.RenderInboundText;
    replaceExistingWake?: true;

    /** The bot's Slack user id, which core strips from a mention's text. */
    slackBotUserId?: string | undefined;
    /** Core settles the Slack receipt of a message that is not a mention. */
    slackReceipt?: true;
    state: StateAdapter;
    /** The engine that the caller resolved for this input, if it did. */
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

/**
 * Persist exclusive inbound work and wake its worker when admitted. On the
 * core Turn engine, append it as a core input instead.
 */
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

/** Persist a stop request for the current Conversation run. */
export async function stopThreadWork(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    conversationStore?: ThreadStore | undefined;
    nowMs?: number;
    /** Runs once the stop request is saved, before its metadata write. */
    onStopSaved?: () => void;
    /** Stop only person input sent at or before this time. */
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

/** Finish an observed stop request under the current worker lease. */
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

/** Clear an accepted wake marker after its delivery finds no runnable work. */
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

/** Mark a conversation runnable when there is no new mailbox message. */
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

/** Record visible conversation activity without making the conversation runnable. */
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

/** Record that a wake-up nudge was accepted for the conversation. */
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

/** Try to acquire the durable execution lease for one conversation. */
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

/**
 * Extend the durable execution lease when the worker checks in. It does not
 * write the stored execution: after a Turn ends, that write reads as new work.
 */
export async function checkInThreadWork(args: {
  conversationId: string;
  leaseToken: string;
  nowMs?: number;
  state: StateAdapter;
}) {
  return await workState.checkInThreadWork(args);
}

/** Drain pending mailbox entries after the caller accepts responsibility. */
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

/** Record the input of the attempt that the lease holder starts. */
export async function claimThreadAttempt(args: {
  conversationId: string;
  inboundMessageIds: readonly string[];
  leaseToken: string;
  nowMs?: number;
  state: StateAdapter;
}): Promise<workState.ClaimThreadAttemptResult> {
  return await workState.claimThreadAttempt(args);
}

/** Acknowledge leased mailbox entries after the handler accepts responsibility. */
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

/** Cancel human-facing pending mailbox rows without requiring a worker lease. */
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

/** Drop pending mailbox rows by id without requiring a worker lease. */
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

/** Remove and return the pending Event input of a Conversation. */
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

/** Mark one author's queued web messages as interrupts. */
export async function steerWebPendingMessages(args: {
  authorIds: readonly string[];
  conversationId: string;
  inboundMessageIds: readonly string[];
  nowMs?: number;
  state: StateAdapter;
}) {
  // Delivery mode is not part of execution metadata, so there is nothing to record.
  return await workState.steerWebPendingMessages(args);
}

/** Mark the leased conversation as needing another queue-delivered slice. */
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

/** Begin a requested turn resume without releasing the current lease. */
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

/** Release the durable execution lease without changing completion state. */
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

/** Finish a leased conversation and report whether runnable work remains. */
export async function completeThreadWork(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  args: {
    conversationId: string;
    leaseToken: string;
    madeProgress?: boolean;
    conversationStore?: ThreadStore | undefined;
    /** Slack installation lookup for a move that waited for this Run. */
    getSlackAdapter?: (() => SlackAdapter) | undefined;
    nowMs?: number;
    /** Keep a raced stop runnable after a stop-aware adapter returns. */
    resumeIfStopped?: boolean;
    state: StateAdapter;
  },
) {
  const result = await workState.completeThreadWork(args);
  await recordExecutionMetadata(app, args);
  if (result !== "lost_lease") await runDeferredMove(app, args);
  return result;
}

/**
 * Store one Destination move until the Run that holds the Conversation ends,
 * on either Turn engine. `idle` means the caller moves now.
 */
export async function deferThreadMove(
  app: Pick<AppContext, "sql">,
  args: { conversationId: string; move: unknown; state: StateAdapter },
) {
  return await workState.deferThreadMove({
    ...args,
    otherEngineHolds: () => compat__coreTurnOpen(app, args.conversationId),
  });
}

/**
 * Run the Slack "Continue here" click that waited for this Run to end. Its
 * failure is logged here, so it never fails the Run that already finished.
 */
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
    // Load on first use: the Slack move imports this module.
    const { continueDeferredSlackClick } =
      await import("@/chat/ingress/slack-thread-unfurl");
    await continueDeferredSlackClick(app, move, args.getSlackAdapter);
  } catch (error) {
    logException(error, "slack.continue_here.deferred.failed", {
      "gen_ai.conversation.id": args.conversationId,
    });
  }
}

/** Record one failed delivery attempt and dead-letter messages at their limit. */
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

/** Record a terminal failure completion for a leased conversation. */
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

/** Recover an expired lease and persist the resulting retry state. */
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

/**
 * Remove a stale active index entry. Stored work whose record is missing or
 * invalid can never run, so it fails first. A failed write keeps the entry
 * for the next heartbeat.
 */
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

/** List active conversation ids by oldest execution update first. */
export async function listActiveThreadIds(args: {
  limit?: number;
  staleBeforeMs?: number;
  state: StateAdapter;
}) {
  return await workState.listActiveThreadIds(args);
}

/** List retained conversations by newest visible activity first. */
export async function listThreadsByActivity(args: {
  limit?: number;
  state: StateAdapter;
}) {
  return await workState.listThreadsByActivity(args);
}
