import type { AppContext } from "@/app/context-types";
import { isTopLevel } from "@/chat/conversations/kind-behavior";
import type { SlackAdapter } from "@chat-adapter/slack";
import type { StateAdapter } from "chat";
import type { Destination } from "@sentry/junior-plugin-api";
import {
  logException,
  logInfo,
  logWarn,
  setSpanAttributes,
  withLogContext,
} from "@/chat/logging";
import {
  holdPendingInput,
  saveHeldInput,
} from "@/chat/conversations/session-stop";
import {
  getConversationStoppedAtMs,
  isHoldingAutomatedInput,
} from "@/chat/conversations/stop-state";
import type { ConversationStore } from "@/chat/conversations/store";
import { isProviderRetryError } from "@/chat/services/provider-error";
import { getTurnRequestDeadline } from "@/chat/runtime/request-deadline";
import {
  ConversationQueueMessageRejectedError,
  nudgeIdempotencyKey,
  type ConversationQueueMessage,
  type ConversationWorkQueue,
} from "./queue";
import { requestLostLeaseRecovery } from "./lost-lease";
import {
  ackMessages,
  beginConversationResume,
  checkInConversationWork,
  claimConversationAttempt,
  clearConsumedConversationWake,
  completeConversationStop,
  completeConversationWork,
  CONVERSATION_WORK_CHECK_IN_INTERVAL_MS,
  CONVERSATION_WORK_MAX_RETRIES,
  countPendingConversationMessages,
  deadLetterAttempt,
  drainConversationMailbox,
  ensureConversationWake,
  getConversationWorkState,
  hasConversationStop,
  isFinalAttempt,
  isInvalidConversationRecordError,
  recordAttemptFailure,
  recordConversationRetry,
  releaseConversationWork,
  requestAnotherSlice,
  startConversationWork,
  type AttemptFailure,
  type BeforeWorkStops,
  type ConversationWorkState,
  type InboundMessage,
} from "./store";
import { isAttemptInterrupt, selectAttemptMessages } from "./attempt-selection";
import { compat__wakeCoreAfterMainRun } from "./compat__core-exclusion";

export const CONVERSATION_WORK_DEFER_DELAY_MS = 15_000;
const CONVERSATION_STOP_CHECK_INTERVAL_MS = 500;

export interface ConversationWorkerContext {
  attempt: InboxAttempt;
  checkIn(): Promise<boolean>;
  conversationId: string;
  destination?: Destination | undefined;
  /** True when the current execution slice must stop at its next safe boundary. */
  shouldYield(): boolean;
  /** Return an AbortSignal backed by the durable Conversation stop request. */
  stopSignal?(): AbortSignal;
  /**
   * Read the stored stop of the Conversation once, and abort `stopSignal`
   * when it stopped during this attempt. A Run calls it at each step.
   */
  checkStop?(): Promise<void>;
}

export interface InboxAttempt {
  ack(): Promise<void>;
  conversationId: string;
  destination?: Destination | undefined;
  /**
   * Give pending mailbox messages to the active Turn. By default only
   * `interrupt` messages for this attempt are offered. With `deferred`, every
   * pending message is offered, and the handler owns Actor and Source scoping.
   */
  drain(
    handle: (messages: InboundMessage[]) => Promise<readonly string[] | void>,
    options?: { deferred?: boolean },
  ): Promise<InboundMessage[]>;
  /**
   * True when a failure of this attempt can end the work: the worker gives up
   * and drops the mailbox. The adapter must record its own failure first.
   * Resume attempts, which have no messages, can also be final.
   */
  isFinalAttempt: boolean;
  messages: InboundMessage[];
}

export interface ConversationWorkerResult {
  /** `paused` waits for an external wake but must resume if a stop raced it. */
  status: "completed" | "deferred" | "lost_lease" | "paused" | "yielded";
  /** Wait before the next wake attempt. Only meaningful when `status` is `deferred`. */
  delayMs?: number;
}

export interface ConversationWorkProcessResult {
  status:
    | "active"
    | "completed"
    | "failed"
    | "lost_lease"
    | "no_work"
    | "pending_requeued"
    | "yielded";
}

export interface ProcessConversationWorkOptions {
  beforeWorkStops?: BeforeWorkStops | undefined;
  checkInIntervalMs?: number | undefined;
  conversationStore?: ConversationStore | undefined;
  /** Slack installation lookup for work that runs after the Run ends. */
  getSlackAdapter?: (() => SlackAdapter) | undefined;
  nowMs?: (() => number) | undefined;
  queue: ConversationWorkQueue;
  run(context: ConversationWorkerContext): Promise<ConversationWorkerResult>;
  softYieldAfterMs?: number | undefined;
  state: StateAdapter;
}

function now(options: ProcessConversationWorkOptions): number {
  return options.nowMs?.() ?? Date.now();
}

/**
 * Record one failed delivery attempt and surface dead-lettered messages.
 *
 * Consumption is logged here so every dead-lettered message leaves a
 * `conversation.work.dead_lettered` trail with its terminal attempt count.
 */
async function recordFailedDeliveryAttempt(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    leaseToken: string;
    nowMs: number;
    messageIds: string[];
    options: ProcessConversationWorkOptions;
  },
): Promise<AttemptFailure> {
  const failure = await recordAttemptFailure(app, {
    conversationId: args.conversationId,
    inboundMessageIds: args.messageIds,
    leaseToken: args.leaseToken,
    conversationStore: args.options.conversationStore,
    nowMs: args.nowMs,
    state: args.options.state,
  });
  for (const message of failure.deadLetteredMessages) {
    logWarn("conversation.work.dead_lettered", {
      "app.conversation.source": message.source,
      "app.inbound.attempt_count": message.attemptCount ?? 0,
      "app.inbound.message_id": message.inboundMessageId,
      "app.inbound.pending_count": failure.pendingCount,
    });
  }
  return failure;
}

/** True only when this attempt dead-lettered messages and left no further pending work. */
function isTerminalFailure(failure: AttemptFailure): boolean {
  return (
    failure.status === "recorded" &&
    failure.deadLetteredMessages.length > 0 &&
    failure.pendingCount === 0
  );
}

/**
 * Return whether a failure of this attempt can end the conversation work. The
 * retry limit applies to every attempt, also one with no messages, such as a
 * resume. A message also ends it at its own delivery limit.
 */
function isLastConversationAttempt(
  work: ConversationWorkState,
  messages: readonly InboundMessage[],
): boolean {
  return (
    (work.execution.retryCount ?? 0) + 1 >= CONVERSATION_WORK_MAX_RETRIES ||
    messages.some((message) => isFinalAttempt(message))
  );
}

function logRetryExhausted(args: {
  error: unknown;
  retryCount: number;
  work: ConversationWorkState;
}): void {
  logException(args.error, "conversation.work.retry.exhausted", {
    "app.run.id": args.work.execution.runId ?? "unknown",
    "app.worker.last_progress_at_ms":
      args.work.execution.lastProgressAtMs ?? args.work.createdAtMs,
    "app.worker.retry_count": args.retryCount,
  });
}

function startLeaseCheckIn(args: {
  conversationId: string;
  leaseToken: string;
  onLostLease: () => void;
  options: ProcessConversationWorkOptions;
}): ReturnType<typeof setInterval> {
  const timer = setInterval(() => {
    const nowMs = now(args.options);
    void checkInConversationWork({
      conversationId: args.conversationId,
      leaseToken: args.leaseToken,
      nowMs,
      state: args.options.state,
    }).then(
      (checkedIn) => {
        if (!checkedIn) {
          args.onLostLease();
          logWarn("conversation.work.check_in.failed");
        }
      },
      (error) => {
        logException(error, "conversation.work.check_in.failed");
      },
    );
  }, args.options.checkInIntervalMs ?? CONVERSATION_WORK_CHECK_IN_INTERVAL_MS);
  (timer as { unref?: () => void }).unref?.();
  return timer;
}

/**
 * Poll the run-scoped stop marker only when an adapter observes remote stops.
 * The stored stop time of the Conversation is the source of truth. The stop
 * marker only makes a running model call end sooner.
 */
function createConversationStopSignal(
  app: Pick<AppContext, "sql">,
  args: {
    conversationId: string;
    initiallyStopped: boolean;
    options: ProcessConversationWorkOptions;
    runId: string;
    startedAtMs: number;
  },
) {
  const controller = new AbortController();
  let checking = false;
  let failureCaptured = false;
  let listening = false;
  let timer: ReturnType<typeof setInterval> | undefined;

  const requestStop = (): void => {
    if (!controller.signal.aborted) {
      controller.abort(new Error("Conversation work stopped"));
    }
  };
  if (args.initiallyStopped) requestStop();

  const check = async (): Promise<void> => {
    if (checking || controller.signal.aborted) return;
    checking = true;
    try {
      const stopped = await hasConversationStop({
        conversationId: args.conversationId,
        runId: args.runId,
        state: args.options.state,
      });
      if (stopped) requestStop();
    } catch (error) {
      if (!failureCaptured) {
        failureCaptured = true;
        logException(error, "conversation.work.stop_check.failed");
      }
    } finally {
      checking = false;
    }
  };

  return {
    async checkStored(): Promise<void> {
      if (controller.signal.aborted) return;
      const stoppedAtMs = await getConversationStoppedAtMs(
        app,
        args.conversationId,
      );
      if (stoppedAtMs !== undefined && stoppedAtMs >= args.startedAtMs) {
        requestStop();
      }
    },
    close(): void {
      if (timer) clearInterval(timer);
    },
    isEnabled(): boolean {
      return listening;
    },
    wasObserved(): boolean {
      return listening && controller.signal.aborted;
    },
    signal(): AbortSignal {
      listening = true;
      if (!timer && !controller.signal.aborted) {
        timer = setInterval(
          () => void check(),
          CONVERSATION_STOP_CHECK_INTERVAL_MS,
        );
        timer.unref?.();
      }
      return controller.signal;
    },
  };
}

/** Process one queue wake-up for a conversation. */
export async function processConversationWork(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "sql" | "state" | "stores"
  >,
  message: ConversationQueueMessage,
  options: ProcessConversationWorkOptions,
): Promise<ConversationWorkProcessResult> {
  return withLogContext({ conversationId: message.conversationId }, () =>
    processConversationWorkInContext(app, message, options),
  );
}

async function processConversationWorkInContext(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "sql" | "state" | "stores"
  >,
  message: ConversationQueueMessage,
  options: ProcessConversationWorkOptions,
): Promise<ConversationWorkProcessResult> {
  const conversationId = message.conversationId;
  let initial: ConversationWorkState | undefined;
  try {
    initial = await getConversationWorkState({
      conversationId,
      state: options.state,
    });
  } catch (error) {
    // Redelivery cannot repair a permanently invalid record, so the delivery
    // is acknowledged as rejected instead of retried until retention expiry.
    if (isInvalidConversationRecordError(error)) {
      throw new ConversationQueueMessageRejectedError(
        "invalid_record",
        `Conversation record failed validation for ${conversationId}`,
        { conversationId },
      );
    }
    throw error;
  }
  const pendingCount = initial ? countPendingConversationMessages(initial) : 0;
  setSpanAttributes({ "app.worker.pending_count": pendingCount });
  if (!initial?.needsRun) {
    if (initial) {
      await clearConsumedConversationWake(app, {
        conversationId,
        conversationStore: options.conversationStore,
        nowMs: now(options),
        state: options.state,
      });
    }
    return { status: "no_work" };
  }
  // Mailbox wakes may omit Destination. Read it only from a root. A child
  // stores its root's Destination, but its work keeps none, so invocation
  // and dispatch workers stay free of provider Destinations.
  let destination = initial.destination;
  if (!destination && options.conversationStore) {
    const stored = await options.conversationStore.get({ conversationId });
    if (stored && isTopLevel(stored)) {
      destination = stored.destination;
    }
  }

  const lease = await startConversationWork(app, {
    conversationId,
    conversationStore: options.conversationStore,
    nowMs: now(options),
    state: options.state,
  });
  if (lease.status === "no_work") {
    await clearConsumedConversationWake(app, {
      conversationId,
      conversationStore: options.conversationStore,
      nowMs: now(options),
      state: options.state,
    });
    return { status: "no_work" };
  }
  // Compat: `deferred` is a core Turn that holds the Conversation. Main
  // waits for it as for its own Run, and the Turn's end wakes it sooner.
  if (lease.status === "active" || lease.status === "deferred") {
    const nudgeNowMs = now(options);
    await ensureConversationWake(app, {
      conversationId,
      conversationStore: options.conversationStore,
      delayMs: CONVERSATION_WORK_DEFER_DELAY_MS,
      idempotencyKey: nudgeIdempotencyKey(
        lease.status,
        conversationId,
        nudgeNowMs,
      ),
      nowMs: nudgeNowMs,
      queue: options.queue,
      replaceExistingWake: true,
      state: options.state,
    });
    if (lease.status === "active") {
      logInfo("conversation.work.nudge.deferred", {
        "app.lease.expires_at_ms": lease.leaseExpiresAtMs,
      });
    } else {
      // Main waits on the other engine.
      logWarn("conversation.work.nudge.deferred", {
        "app.lease.held_by": "core",
      });
    }
    return { status: "active" };
  }

  const startedAtMs = now(options);
  const softYieldDeadlineMs =
    startedAtMs +
    (options.softYieldAfterMs ?? app.config.conversationWorkSoftYieldAfterMs);
  let attemptMessageIds: string[] = [];
  let attemptSelectedMessageIds = new Set<string>();
  let attemptStartInterruptIds = new Set<string>();
  let failedWithoutProgress = false;
  let leaseLost = false;
  const markLeaseLost = (): void => {
    leaseLost = true;
  };
  const timer = startLeaseCheckIn({
    conversationId,
    leaseToken: lease.leaseToken,
    onLostLease: markLeaseLost,
    options,
  });
  logInfo("conversation.work.lease.acquired", {
    "app.lease.expires_at_ms": lease.leaseExpiresAtMs,
    "app.worker.soft_yield_deadline_ms": softYieldDeadlineMs,
  });

  const drain = (
    handle: (messages: InboundMessage[]) => Promise<readonly string[] | void>,
    drainOptions?: { deferred?: boolean },
  ) =>
    drainConversationMailbox(app, {
      conversationId,
      leaseToken: lease.leaseToken,
      conversationStore: options.conversationStore,
      handle: async (messages) => {
        // Interrupts that were pending but not selected when the attempt
        // started belong to a later actor-scoped attempt. Selected, newly
        // arrived, and newly steered interrupts remain eligible for this
        // attempt's drain. A `deferred` drain scopes the messages itself.
        const candidates = drainOptions?.deferred
          ? messages
          : messages.filter(
              (message) =>
                message.delivery === "interrupt" &&
                (attemptSelectedMessageIds.has(message.inboundMessageId) ||
                  !attemptStartInterruptIds.has(message.inboundMessageId)),
            );
        if (candidates.length === 0) {
          return [];
        }
        return (
          (await handle(candidates)) ??
          candidates.map((message) => message.inboundMessageId)
        );
      },
      nowMs: now(options),
      state: options.state,
    });

  const requestDeadlineAtMs = getTurnRequestDeadline()?.deadlineAtMs;
  const shouldYield = (): boolean =>
    // Lease ownership is no longer confirmed, so this worker must stop.
    leaseLost ||
    // The worker soft limit reserves time to persist state and release the lease.
    now(options) >= softYieldDeadlineMs ||
    // Nested work can inherit an older host request deadline. Stop after that
    // absolute deadline, even if this worker acquired its lease later.
    (requestDeadlineAtMs !== undefined && Date.now() >= requestDeadlineAtMs);
  const checkIn = async (): Promise<boolean> => {
    const checkedIn = await checkInConversationWork({
      conversationId,
      leaseToken: lease.leaseToken,
      nowMs: now(options),
      state: options.state,
    });
    if (!checkedIn) {
      markLeaseLost();
    }
    return checkedIn;
  };
  const yieldWork = async (): Promise<ConversationWorkProcessResult> => {
    const yieldNowMs = now(options);
    await ensureConversationWake(app, {
      conversationId,
      conversationStore: options.conversationStore,
      idempotencyKey: nudgeIdempotencyKey("yield", conversationId, yieldNowMs),
      nowMs: yieldNowMs,
      queue: options.queue,
      replaceExistingWake: true,
      state: options.state,
    });
    const released = await releaseConversationWork(app, {
      conversationId,
      leaseToken: lease.leaseToken,
      conversationStore: options.conversationStore,
      nowMs: yieldNowMs,
      state: options.state,
    });
    if (!released) {
      return { status: "lost_lease" };
    }
    logInfo("conversation.work.yielded", {
      "app.worker.elapsed_ms": now(options) - startedAtMs,
      "app.worker.soft_yield_deadline_ms": softYieldDeadlineMs,
    });
    return { status: "yielded" };
  };

  try {
    let hasRun = false;
    let resumeIfStopped = false;
    /* oxlint-disable no-await-in-loop -- Each slice reads the work state that the slice before it left. */
    while (true) {
      attemptMessageIds = [];
      const leasedWork = await getConversationWorkState({
        conversationId,
        state: options.state,
      });
      if (
        !leasedWork ||
        leasedWork.lease?.leaseToken !== lease.leaseToken ||
        leaseLost
      ) {
        markLeaseLost();
        await requestLostLeaseRecovery(app, {
          conversationId,
          destination,
          leaseToken: lease.leaseToken,
          nowMs: now(options),
          options,
        });
        return { status: "lost_lease" };
      }

      const resumePending = leasedWork.execution.status === "paused";
      const attemptMessages = selectAttemptMessages(leasedWork);
      const runId = leasedWork.execution.runId;
      if (!runId) {
        throw new Error(`Conversation run is missing for ${conversationId}`);
      }
      attemptStartInterruptIds = new Set(
        leasedWork.messages
          .filter((message) => isAttemptInterrupt(message, leasedWork))
          .map((message) => message.inboundMessageId),
      );

      if (hasRun && shouldYield()) {
        if (resumePending) {
          return await yieldWork();
        }
        break;
      }

      if (resumePending && attemptMessages.length === 0) {
        const resumeStarted = await beginConversationResume(app, {
          conversationId,
          leaseToken: lease.leaseToken,
          conversationStore: options.conversationStore,
          nowMs: now(options),
          state: options.state,
        });
        if (!resumeStarted) {
          markLeaseLost();
          await requestLostLeaseRecovery(app, {
            conversationId,
            destination,
            leaseToken: lease.leaseToken,
            nowMs: now(options),
            options,
          });
          return { status: "lost_lease" };
        }
      }

      attemptMessageIds = attemptMessages.map(
        (message) => message.inboundMessageId,
      );
      // A stop can take Event input between this read and the claim. Then
      // select again, so the Turn never runs input that the stop held.
      if (attemptMessageIds.length > 0) {
        // A stop saves its hold before it takes the mailbox lock, so this
        // claim can win that lock first. Hold the Events here then: the
        // claim below sees them gone or held and starts no Turn on them.
        if (
          attemptMessages.some((message) => message.source === "event") &&
          (await isHoldingAutomatedInput(app, conversationId))
        ) {
          await holdPendingInput(app, conversationId, {
            conversationStore: options.conversationStore,
            nowMs: now(options),
            state: options.state,
          });
        }
        const claim = await claimConversationAttempt({
          conversationId,
          inboundMessageIds: attemptMessageIds,
          leaseToken: lease.leaseToken,
          nowMs: now(options),
          state: options.state,
        });
        if (claim.status === "held") {
          await saveHeldInput(app, conversationId, claim.messages);
          if (claim.pendingCount === 0 && !resumePending) {
            break;
          }
        }
        if (claim.status !== "claimed") {
          continue;
        }
      }
      attemptSelectedMessageIds = new Set(attemptMessageIds);
      const ack = async (): Promise<void> => {
        const acknowledged = await ackMessages(app, {
          conversationId,
          inboundMessageIds: attemptMessageIds,
          leaseToken: lease.leaseToken,
          conversationStore: options.conversationStore,
          nowMs: now(options),
          state: options.state,
        });
        if (!acknowledged) {
          markLeaseLost();
          throw new Error(
            `Conversation work lease lost before inbox ack for ${conversationId}`,
          );
        }
      };
      const stop = createConversationStopSignal(app, {
        conversationId,
        initiallyStopped: await hasConversationStop({
          conversationId,
          runId,
          state: options.state,
        }),
        options,
        runId,
        startedAtMs: now(options),
      });
      const workerContext: ConversationWorkerContext = {
        attempt: {
          ack,
          conversationId,
          destination,
          drain,
          isFinalAttempt: isLastConversationAttempt(
            leasedWork,
            attemptMessages,
          ),
          messages: attemptMessages,
        },
        conversationId,
        destination,
        shouldYield,
        stopSignal: stop.signal,
        checkStop: stop.checkStored,
        checkIn,
      };

      let result: ConversationWorkerResult;
      try {
        result = await options.run(workerContext);
      } finally {
        stop.close();
      }
      resumeIfStopped ||= stop.isEnabled();
      hasRun = true;
      if (result.status === "lost_lease") {
        await requestLostLeaseRecovery(app, {
          conversationId,
          destination,
          leaseToken: lease.leaseToken,
          nowMs: now(options),
          options,
        });
        return { status: "lost_lease" };
      }
      if (leaseLost) {
        await requestLostLeaseRecovery(app, {
          conversationId,
          destination,
          leaseToken: lease.leaseToken,
          nowMs: now(options),
          options,
        });
        return { status: "lost_lease" };
      }
      if (result.status === "completed" && stop.wasObserved()) {
        const stopped = await completeConversationStop(app, {
          conversationId,
          conversationStore: options.conversationStore,
          leaseToken: lease.leaseToken,
          nowMs: now(options),
          runId,
          state: options.state,
        });
        if (stopped.status === "lost_lease") {
          markLeaseLost();
          await requestLostLeaseRecovery(app, {
            conversationId,
            destination,
            leaseToken: lease.leaseToken,
            nowMs: now(options),
            options,
          });
          return { status: "lost_lease" };
        }
      }
      if (result.status === "yielded") {
        const sliceRequested = await requestAnotherSlice(app, {
          conversationId,
          destination,
          leaseToken: lease.leaseToken,
          conversationStore: options.conversationStore,
          nowMs: now(options),
          state: options.state,
        });
        if (!sliceRequested) {
          return { status: "lost_lease" };
        }
        return await yieldWork();
      }

      if (result.status === "deferred") {
        const deferredNowMs = now(options);
        const released = await releaseConversationWork(app, {
          conversationId,
          leaseToken: lease.leaseToken,
          conversationStore: options.conversationStore,
          nowMs: deferredNowMs,
          state: options.state,
        });
        if (!released) {
          return { status: "lost_lease" };
        }
        const wake = await ensureConversationWake(app, {
          conversationId,
          conversationStore: options.conversationStore,
          delayMs: result.delayMs,
          idempotencyKey: nudgeIdempotencyKey(
            "deferred",
            conversationId,
            deferredNowMs,
          ),
          nowMs: deferredNowMs,
          queue: options.queue,
          state: options.state,
        });
        return wake.status === "enqueued"
          ? { status: "pending_requeued" }
          : { status: "completed" };
      }

      // A run that returns without durably handling any attempted message is a
      // failed delivery attempt, even when the runner swallowed its error.
      if (attemptMessageIds.length > 0) {
        const failure = await recordFailedDeliveryAttempt(app, {
          conversationId,
          leaseToken: lease.leaseToken,
          nowMs: now(options),
          messageIds: attemptMessageIds,
          options,
        });
        if (isTerminalFailure(failure)) {
          if (failure.retryCount >= CONVERSATION_WORK_MAX_RETRIES) {
            logRetryExhausted({
              error: new Error(
                "Conversation work stopped after repeated failed attempts",
              ),
              retryCount: failure.retryCount,
              work: leasedWork,
            });
          }
          await deadLetterAttempt(app, {
            conversationId,
            leaseToken: lease.leaseToken,
            conversationStore: options.conversationStore,
            nowMs: now(options),
            state: options.state,
          });
          return { status: "failed" };
        }
        if (failure.status === "lost_lease") {
          return { status: "lost_lease" };
        }
        if (failure.status === "recorded") {
          failedWithoutProgress = true;
          break;
        }
      }

      if (result.status === "paused") {
        break;
      }

      const next = await getConversationWorkState({
        conversationId,
        state: options.state,
      });
      if (!next || next.lease?.leaseToken !== lease.leaseToken) {
        return { status: "lost_lease" };
      }
      if (
        next.execution.status !== "paused" &&
        countPendingConversationMessages(next) === 0
      ) {
        break;
      }
    }
    /* oxlint-enable no-await-in-loop */

    const completion = await completeConversationWork(app, {
      conversationId,
      leaseToken: lease.leaseToken,
      madeProgress: !failedWithoutProgress,
      // A stop that raced an external pause must reach the paused Turn.
      resumeIfStopped,
      conversationStore: options.conversationStore,
      getSlackAdapter: options.getSlackAdapter,
      nowMs: now(options),
      state: options.state,
    });
    if (completion === "lost_lease") {
      return { status: "lost_lease" };
    }
    if (completion === "pending") {
      const nudgeNowMs = now(options);
      const wake = await ensureConversationWake(app, {
        conversationId,
        conversationStore: options.conversationStore,
        idempotencyKey: nudgeIdempotencyKey(
          "pending",
          conversationId,
          nudgeNowMs,
        ),
        nowMs: nudgeNowMs,
        queue: options.queue,
        state: options.state,
      });
      return wake.status === "enqueued"
        ? { status: "pending_requeued" }
        : { status: "completed" };
    }

    await compat__wakeCoreAfterMainRun(app, conversationId, now(options));
    logInfo("conversation.work.completed", {
      "app.worker.elapsed_ms": now(options) - startedAtMs,
    });
    return { status: "completed" };
  } catch (error) {
    const errorNowMs = now(options);
    // A failed run must not both NACK the queue delivery and schedule a
    // recovery nudge. Once durable recovery state is recorded and one nudge is
    // sent, the delivery is acknowledged; only when recording recovery state
    // itself fails is the error rethrown so plain redelivery retries it.
    let recoveryRecorded = false;
    try {
      const failure =
        attemptMessageIds.length > 0
          ? await recordFailedDeliveryAttempt(app, {
              conversationId,
              leaseToken: lease.leaseToken,
              nowMs: errorNowMs,
              messageIds: attemptMessageIds,
              options,
            })
          : undefined;
      if (failure && isTerminalFailure(failure)) {
        if (failure.retryCount >= CONVERSATION_WORK_MAX_RETRIES) {
          logRetryExhausted({
            error,
            retryCount: failure.retryCount,
            work: initial,
          });
        }
        await deadLetterAttempt(app, {
          conversationId,
          leaseToken: lease.leaseToken,
          conversationStore: options.conversationStore,
          nowMs: errorNowMs,
          state: options.state,
        });
      } else if (failure?.status === "recorded") {
        await releaseConversationWork(app, {
          conversationId,
          leaseToken: lease.leaseToken,
          conversationStore: options.conversationStore,
          nowMs: errorNowMs,
          state: options.state,
        });
        await ensureConversationWake(app, {
          conversationId,
          conversationStore: options.conversationStore,
          idempotencyKey: nudgeIdempotencyKey(
            "error",
            conversationId,
            errorNowMs,
          ),
          nowMs: errorNowMs,
          queue: options.queue,
          replaceExistingWake: true,
          state: options.state,
        });
      } else {
        const retry = failure
          ? failure.status
          : await recordConversationRetry(app, {
              beforeWorkStops: options.beforeWorkStops,
              conversationId,
              leaseToken: lease.leaseToken,
              conversationStore: options.conversationStore,
              nowMs: errorNowMs,
              state: options.state,
            });
        if (retry === "stopped") {
          logException(error, "conversation.work.retry.exhausted", {
            "app.run.id": initial.execution.runId ?? "unknown",
            "app.worker.last_progress_at_ms":
              initial.execution.lastProgressAtMs ?? initial.createdAtMs,
            "app.worker.retry_count":
              failure?.retryCount ?? (initial.execution.retryCount ?? 0) + 1,
          });
          recoveryRecorded = true;
          return { status: "failed" };
        }
        const sliceRequested = await requestAnotherSlice(app, {
          conversationId,
          destination,
          leaseToken: lease.leaseToken,
          conversationStore: options.conversationStore,
          nowMs: errorNowMs,
          state: options.state,
        });
        if (sliceRequested) {
          await ensureConversationWake(app, {
            conversationId,
            conversationStore: options.conversationStore,
            idempotencyKey: nudgeIdempotencyKey(
              "error",
              conversationId,
              errorNowMs,
            ),
            nowMs: errorNowMs,
            queue: options.queue,
            replaceExistingWake: true,
            state: options.state,
          });
        }
        await releaseConversationWork(app, {
          conversationId,
          leaseToken: lease.leaseToken,
          conversationStore: options.conversationStore,
          nowMs: errorNowMs,
          state: options.state,
        });
      }
      recoveryRecorded = true;
    } catch (recoveryError) {
      logException(recoveryError, "conversation.work.requeue.failed");
    }
    if (!isProviderRetryError(error)) {
      logException(error, "conversation.work.failed", {
        "app.worker.elapsed_ms": now(options) - startedAtMs,
      });
    }
    if (!recoveryRecorded) {
      throw error;
    }
    return { status: "failed" };
  } finally {
    clearInterval(timer);
  }
}
