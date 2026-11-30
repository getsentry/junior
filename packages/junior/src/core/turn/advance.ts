// A wake runs a Conversation's Turn work in one invocation, as a loop: place
// the waiting inputs, claim the next Turn, run one step on the stored history,
// commit it, and repeat, also past the end of a Turn, until no Turn can run or
// the deadline nears and the loop yields to a new wake. A write that loses its
// lease changes nothing, so the loop stops and the new lease holder owns the
// Turn. While a step runs, the invocation aborts it when its lease is lost or
// at its deadline. When the invocation throws, it queues the Turn again for the
// queue's retry of the wake. A model request that fails in a way that can work
// later queues the Turn with `not_before` and a wake after a backoff. Both
// count toward `maxAttempts`: the queue retries without a limit, so a claim
// past it fails the Turn. Host code that throws `TurnFailedError` ends the Turn
// as failed, with no retry. After a Turn ends, it sends the Turn-ended message
// and goes on to the next Turn. A Turn that waits gets the wake that its stored
// state calls for.
import {
  extractGenAiUsageSummary,
  logException,
  logWarn,
} from "@/chat/logging";
import {
  agentTurnCostUsd,
  agentTurnTotalTokens,
  type AgentTurnUsage,
} from "@/chat/usage";
import type { EngineContext } from "@/core/engine-context";
import { loadAgentHistory } from "@/core/history/read";
import type { ModelClient, ModelSettings } from "@/core/model/client";
import {
  ModelRequestError,
  modelFailureAttributes,
  type ModelFailure,
} from "@/core/model/failure";
import { assemblePrompt } from "@/core/prompt/assemble";
import type { PromptLayout } from "@/core/prompt/layout";
import { setActiveSpanAttributes } from "@/core/telemetry";
import type { StepTools } from "@/core/tool";
import { TurnFailedError } from "@/core/turn/failure";
import {
  findTurnInputs,
  findUnreadInputs,
  markInputsAttempted,
  type TurnInputRecord,
  type UnreadInput,
} from "@/core/turn/inbox";
import type { PlacementRules } from "@/core/turn/place";
import {
  endFailedTurn,
  placeInputs,
  reconcileTurn,
  resendTurnsEnded,
} from "@/core/turn/schedule";
import {
  claimTurn,
  commitStep,
  findOpenTurn,
  holdsLease,
  releaseTurn,
  type ClaimedTurn,
  type TurnFailure,
  type TurnLease,
} from "@/core/turn/state";
import { runStep, StepDeadlineError } from "@/core/turn/step";
import { announceWait, expireWaits } from "@/core/turn/wait";
import { publishWake } from "@/core/turn/wake";

// How often a running step checks that its lease still holds. A cancel or a
// takeover stops the step's model request and tools within this time.
const LEASE_CHECK_INTERVAL_MS = 1_000;

/**
 * How long before its lease ends an invocation stops its step: the time it
 * keeps to commit what the step has and send the next wake before the host
 * stops it. It is main's `FUNCTION_TIMEOUT_BUFFER_SECONDS`, the time
 * main keeps for the same work: abort, save, and schedule the continuation.
 */
export const STEP_DEADLINE_BUFFER_MS = 20_000;

/**
 * The least time before the deadline that the loop starts another step with.
 * A step that the deadline cuts off wastes its model request and counts
 * toward `maxAttempts`. 120 s fits a long model reply, about 8k output tokens.
 */
export const MIN_STEP_BUDGET_MS = 120_000;

// How far the queue's clock, which stamps a wake, can differ from the
// database's, which stamps a Turn's end. A Turn-ended message sent again
// costs one message, so the margin is wide.
const CLOCK_SKEW_MS = 60_000;

/** What the host gives `advanceConversation` to run its steps. */
export type AdvanceTurnOptions = {
  /** Decide which waiting inputs wait, drop or take a Turn, at each pass. */
  placement: PlacementRules;
  client: ModelClient;
  /**
   * Gives the prompt layout of the claimed Turn, which says how core builds
   * the prompt of each model request: the system prompt, and the messages
   * after the history, with the unread inputs where its `inputs()` fragment
   * is. Only a model request calls it.
   */
  prompt: (turn: ClaimedTurn) => Promise<PromptLayout>;
  /** Gives the model settings of the claimed Turn, at each step. */
  modelSettings: (turn: ClaimedTurn) => Promise<ModelSettings>;
  /**
   * Gives the tools of one step of the claimed Turn, from the Turn and all of
   * its inputs. Core closes them when the step ends.
   */
  tools: (turn: ClaimedTurn, inputs: TurnInputRecord[]) => Promise<StepTools>;
  /**
   * Caps the tries of one step, both the retries of a failed invocation and
   * of a failed model request. A commit resets `attempts`, so the cap does
   * not limit the steps of a Turn.
   */
  maxAttempts: number;
  /**
   * Compat: exists only so main's readers keep working; delete it once they
   * read `junior_turns`. Core calls it before each step with the inputs that
   * were unread at its claim, before the commit that reads them, so the host
   * can write their rows first. It must be safe to run again.
   */
  compat__inputsRead?: (
    turn: ClaimedTurn,
    inputs: UnreadInput[],
  ) => Promise<void>;
  /**
   * Runs the work of one step of the claimed Turn in the host's telemetry
   * context, so each span, log and failure capture of the step carries it.
   */
  withStepContext?: <T>(turn: ClaimedTurn, run: () => Promise<T>) => Promise<T>;
  /**
   * Reports a failure to the host's error tracker under main's event name,
   * and gives the event id. When the failure ends the Turn, core stores the
   * id as its `failure_event_id`.
   */
  captureFailure?: CaptureFailure;
};

/** The event names of main for the failures that core reports. */
type FailureEventName =
  | "conversation.work.failed"
  | "conversation.work.retry.exhausted"
  | "conversation.turn.agent_run_failed"
  | "agent.turn.execution.failed";

type CaptureFailure = (
  error: unknown,
  eventName: FailureEventName,
  attributes: Record<string, string | number>,
) => string | undefined;

/** A wake that the queue delivers. */
export type Wake = {
  conversationId: string;
  /** When the queue took the wake. */
  sentAt: Date;
  /** How often the queue has delivered the wake: 1 the first time. */
  deliveryCount: number;
};

/**
 * Runs the Turn work of one wake: passes of `runNextStep`, one after another,
 * through the Conversation's Turns in order, until no Turn can run. It
 * yields to a new wake when less than `MIN_STEP_BUDGET_MS` is left before
 * the deadline.
 */
export async function advanceConversation(
  ctx: Pick<EngineContext, "executor" | "queue" | "owner" | "leaseMs">,
  { conversationId, sentAt, deliveryCount }: Wake,
  options: AdvanceTurnOptions,
): Promise<void> {
  const deadlineAtMs = Date.now() + ctx.leaseMs - STEP_DEADLINE_BUFFER_MS;
  if (deliveryCount > 1) {
    // An earlier delivery can end a Turn and stop before it sends the
    // Turn-ended message. Each Turn that it ended ended after the wake.
    await resendTurnsEnded(
      ctx,
      conversationId,
      new Date(sentAt.getTime() - CLOCK_SKEW_MS),
    );
  }
  // A wait's own wake comes at its `wait_until`.
  await expireWaits(ctx, conversationId);
  // The first pass always runs: the invocation starts with its full budget.
  let next = await runNextStep(ctx, conversationId, deadlineAtMs, options);
  while (next && deadlineAtMs - Date.now() >= MIN_STEP_BUDGET_MS) {
    // oxlint-disable-next-line no-await-in-loop -- Each step runs on the history that the step before it committed.
    next = await runNextStep(ctx, conversationId, deadlineAtMs, options);
  }
  if (!next) {
    return;
  }
  if ("ended" in next) {
    // The next pass places the inputs that waited behind the ended Turn, so
    // the wake goes out even when no Turn is queued.
    await publishWake(ctx, conversationId, {
      idempotencyKey: `yield:${next.ended}:ended`,
    });
    return;
  }
  // The lease epoch moves at each claim, so a step that runs again, such as
  // after a stale reply, still gets its own wake.
  await publishWake(ctx, conversationId, {
    idempotencyKey: `yield:${next.turnId}:${next.leaseEpoch}`,
  });
}

/**
 * A Turn that a pass ended. The pass sent its Turn-ended message, and the
 * loop places the waiting inputs and runs the next Turn, so it sent no wake.
 */
type EndedTurn = { ended: string };

async function turnEnded(
  ctx: Pick<EngineContext, "executor" | "queue">,
  turnId: string,
): Promise<EndedTurn> {
  await reconcileTurn(ctx, turnId, { wake: false });
  return { ended: turnId };
}

/**
 * One pass of the loop: places the waiting inputs, then claims the
 * Conversation's next Turn and runs one step of it, which must end by
 * `deadlineAtMs`. Returns the claim when the Turn is queued for its next
 * step, or the Turn that ended. Undefined when no Turn can be claimed, or
 * the Turn waits.
 */
export async function runNextStep(
  {
    executor,
    queue,
    owner,
  }: Pick<EngineContext, "executor" | "queue" | "owner">,
  conversationId: string,
  deadlineAtMs: number,
  options: AdvanceTurnOptions,
): Promise<ClaimedTurn | EndedTurn | undefined> {
  await placeInputs({ executor, queue }, conversationId, options.placement);
  const open = await findOpenTurn({ executor }, conversationId);
  if (!open) {
    return undefined;
  }
  // The lease ends with the invocation, so a crash frees the Turn then.
  const leaseMs = Math.max(
    0,
    deadlineAtMs + STEP_DEADLINE_BUFFER_MS - Date.now(),
  );
  const claim = await claimTurn({ executor, owner, leaseMs }, open.turnId);
  if (!claim) {
    return undefined;
  }
  const startedAtMs = Date.now();
  const inStepContext = options.withStepContext ?? ((_turn, run) => run());
  try {
    // Inside the try, so a failed write here also releases the lease. After
    // the Turn ends, the release matches nothing, so an error in
    // reconcileTurn only makes the queue retry the wake.
    return await inStepContext(claim, async () => {
      try {
        // An attempt takes the inputs that are unread when it claims the
        // Turn. A failed Turn drops them, and moves only inputs that came
        // after its last claim.
        const unread = await findUnreadInputs({ executor }, claim.turnId);
        await markInputsAttempted(
          { executor },
          unread.map((input) => input.inputId),
        );
        if (claim.attempts > options.maxAttempts) {
          return (await endFailedTurn(
            { executor },
            claim,
            "attempts_exhausted",
            captureAttemptsExhausted(claim, options.captureFailure),
          ))
            ? await turnEnded({ executor, queue }, claim.turnId)
            : undefined;
        }
        return await runClaimedStep(
          { executor, queue },
          claim,
          { unread, deadlineAtMs },
          options,
        );
      } catch (error) {
        // Model requests do not throw, so no provider retry reaches here,
        // unlike main's worker. Captured in the step's context.
        options.captureFailure?.(error, "conversation.work.failed", {
          "app.worker.elapsed_ms": Date.now() - startedAtMs,
        });
        throw error;
      }
    });
  } catch (error) {
    // The queue retries the wake. With a live lease, the retry would claim
    // nothing and the Turn would stay running.
    try {
      await releaseTurn({ executor }, claim);
    } catch (releaseError) {
      // The first error caused the failure, so it reaches the caller. The
      // lease expires, and then a retry can claim the Turn.
      logException(releaseError, "turn.release.failed", {
        "app.turn.id": claim.turnId,
      });
    }
    throw error;
  }
}

async function runClaimedStep(
  { executor, queue }: Pick<EngineContext, "executor" | "queue">,
  claim: ClaimedTurn,
  { unread, deadlineAtMs }: { unread: UnreadInput[]; deadlineAtMs: number },
  {
    client,
    prompt,
    modelSettings,
    tools,
    maxAttempts,
    compat__inputsRead,
    captureFailure,
  }: AdvanceTurnOptions,
): Promise<ClaimedTurn | EndedTurn | undefined> {
  if (unread.length > 0) {
    await compat__inputsRead?.(claim, unread);
  }
  const history = await loadAgentHistory({ executor }, claim.conversationId);
  setActiveSpanAttributes({
    "app.turn.step_seq": claim.stepSeq,
    "gen_ai.conversation.id": claim.conversationId,
  });
  const step = await endTurnOnTurnFailedError(
    { executor, queue },
    claim,
    captureFailure,
    async () => {
      const stepTools = await tools(
        claim,
        await findTurnInputs({ executor }, claim.turnId),
      );
      return whileLeased({ executor }, claim, deadlineAtMs, (signal) =>
        runStep({
          history,
          // Only a model request picks and builds the prompt and reads the
          // model settings. A tool batch must follow its tool calls, so the
          // inputs wait for the model request after the batch.
          request: async () => {
            const assembled = await assemblePrompt(
              await prompt(claim),
              { turn: claim, history, inputs: unread },
              { signal },
            );
            // The step after a wait can follow other Turns' replies. With no
            // host message after them, the model has nothing to answer.
            if (
              claim.resumedFrom.length > 0 &&
              assembled.messages.at(-1)?.role === "assistant"
            ) {
              throw new TurnFailedError(
                "The Turn resumed after a wait, but no prompt message follows the last reply",
                { failureCode: "agent_run_failed" },
              );
            }
            return { ...assembled, model: await modelSettings(claim) };
          },
          tools: stepTools.definitions,
          hooks: stepTools.hooks,
          client,
          session: claim.conversationId,
          // A later claim of the same step means an earlier attempt did not
          // commit.
          replay: claim.attempts > 1,
          // Tool calls pending at a Turn's first step belong to an earlier
          // Turn.
          skipDanglingToolCalls: claim.stepSeq === 0,
          signal,
          deadlineAtMs,
        }),
      ).finally(() => stepTools.close());
    },
  );
  if (!step || "ended" in step) {
    return step;
  }
  if ("stopped" in step) {
    // A model request that the deadline cut off is not the model's failure,
    // so it runs again with no backoff. Each try counts toward
    // `maxAttempts`, so a request that never fits in an invocation fails the
    // Turn instead of running without end.
    if (step.stopped === "deadline") {
      const retried = await retryStep({ executor, queue }, claim);
      return retried === "queued" ? undefined : retried;
    }
    return undefined;
  }
  const { result, newMessages } = step.value;
  switch (result.outcome) {
    case "continue":
    case "completed":
    case "waiting": {
      const committed = await commitStep(
        { executor },
        claim,
        result,
        newMessages,
      );
      // A queued Turn's next step runs in this loop, so it needs no wake.
      if (committed === "continue" || committed === "stale") {
        return claim;
      }
      // The loop goes on to the next Turn. The claim's lease epoch keys the
      // wake of a yield.
      if (typeof committed === "object" && result.outcome === "waiting") {
        await announceWait({ queue }, claim, {
          untilMs: result.wait.untilMs,
          cancelled: committed.cancelled,
        });
        return claim;
      }
      return committed
        ? await turnEnded({ executor, queue }, claim.turnId)
        : undefined;
    }
    case "failed": {
      // The failed reply is dropped, but the provider may have billed it,
      // such as a stream that failed after its input tokens were counted.
      // An error response has a usage of zeros, and it adds nothing.
      const usage = extractGenAiUsageSummary(result.reply);
      const discarded =
        (agentTurnTotalTokens(usage) ?? 0) > 0 ||
        (agentTurnCostUsd(usage) ?? 0) > 0
          ? usage
          : undefined;
      const delayMs = modelRetryDelayMs(
        result.failure,
        claim.attempts,
        maxAttempts,
      );
      if (delayMs !== undefined) {
        const retried = await retryStep({ executor, queue }, claim, {
          delayMs,
          discarded,
        });
        if (retried !== "queued") {
          return retried;
        }
        logWarn("agent.turn.provider.retrying", {
          ...modelFailureAttributes(result.failure),
          "app.ai.provider_error.retry_attempt": claim.attempts,
          "app.turn.id": claim.turnId,
        });
        return undefined;
      }
      // The capture comes before the commit. A crash between the two runs
      // the step again, so a failure that repeats is captured twice.
      const failure = captureModelFailure(result.failure);
      return (await endFailedTurn(
        { executor },
        claim,
        result.failure.message,
        failure,
        discarded,
      ))
        ? await turnEnded({ executor, queue }, claim.turnId)
        : undefined;
    }
    default: {
      const unhandled: never = result;
      throw new Error(`Unhandled step result: ${JSON.stringify(unhandled)}`);
    }
  }
}

/**
 * Queues the Turn again, claimable after `delayMs`, and sends a wake then.
 * `queued` when it did. A crash between the release and the publish leaves
 * the Turn queued with no message, and the sweep sends it again. A
 * superseded Turn ends at the release, so it gets no retry. Undefined when
 * the lease is lost.
 */
async function retryStep(
  { executor, queue }: Pick<EngineContext, "executor" | "queue">,
  claim: ClaimedTurn,
  options: { delayMs?: number; discarded?: AgentTurnUsage | undefined } = {},
): Promise<"queued" | EndedTurn | undefined> {
  const released = await releaseTurn({ executor }, claim, options);
  if (released === "queued") {
    await publishWake({ queue }, claim.conversationId, {
      delayMs: options.delayMs,
    });
    return "queued";
  }
  return released
    ? await turnEnded({ executor, queue }, claim.turnId)
    : undefined;
}

/**
 * Runs `run`, the step and the host code it calls. A `TurnFailedError` from
 * the host ends the Turn as failed with its failure, and gives the ended
 * Turn, or undefined when the lease is lost. Other errors reach
 * `runNextStep`, which releases the lease for a retry.
 */
async function endTurnOnTurnFailedError<T>(
  { executor, queue }: Pick<EngineContext, "executor" | "queue">,
  claim: ClaimedTurn,
  captureFailure: CaptureFailure | undefined,
  run: () => Promise<T>,
): Promise<T | EndedTurn | undefined> {
  try {
    return await run();
  } catch (error) {
    const failed = findTurnFailedError(error);
    if (!failed) {
      throw error;
    }
    return (await endFailedTurn(
      { executor },
      claim,
      failed.message,
      captureExecutionFailure(failed, captureFailure),
    ))
      ? await turnEnded({ executor, queue }, claim.turnId)
      : undefined;
  }
}

/**
 * The failure of a host's `TurnFailedError`. One with no event id, which the
 * host did not report, is reported as main's failed agent run.
 */
function captureExecutionFailure(
  failed: TurnFailedError,
  captureFailure: CaptureFailure | undefined,
): TurnFailure {
  const { failure } = failed;
  if (failure.eventId || !captureFailure) {
    return failure;
  }
  const eventId = captureFailure(failed, "agent.turn.execution.failed", {
    "app.ai.execution_failure_reason": failure.failureCode,
    ...(failure.failureReason
      ? { "app.ai.failure_reason": failure.failureReason }
      : undefined),
  });
  return eventId ? { ...failure, eventId } : failure;
}

/**
 * The failure of a Turn whose step failed on each try, reported as main's
 * worker reports its last retry and the failed Turn. The Turn's event is the
 * failed Turn's.
 */
function captureAttemptsExhausted(
  claim: ClaimedTurn,
  captureFailure: CaptureFailure | undefined,
): TurnFailure {
  const failure: TurnFailure = { failureCode: "agent_run_failed" };
  if (!captureFailure) {
    return failure;
  }
  // Sentry drops a second capture of the same error, so each has its own.
  const message = "The Turn's step failed on each try";
  captureFailure(new Error(message), "conversation.work.retry.exhausted", {
    "app.run.id": claim.turnId,
    "app.worker.retry_count": claim.attempts - 1,
  });
  // Main's keys. The Turn is the Run.
  const eventId = captureFailure(
    new Error(message),
    "conversation.turn.agent_run_failed",
    {
      conversationId: claim.conversationId,
      runId: claim.turnId,
      turnId: claim.turnId,
    },
  );
  return eventId ? { ...failure, eventId } : failure;
}

/**
 * The `TurnFailedError` that `error` is or wraps. `assemblePrompt` wraps a
 * fragment's or a required loader's error, with the original as `cause`, so
 * that the error names the fragment or loader.
 */
function findTurnFailedError(error: unknown): TurnFailedError | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof TurnFailedError) {
      return cause;
    }
  }
  return undefined;
}

// Main's provider backoff: 2 s, 4 s, 8 s, before jitter. With jitter, the
// longest wait is 90 s, well inside the sweep's stale window.
const MODEL_RETRY_BASE_DELAY_MS = 2_000;
const MODEL_RETRY_MAX_DELAY_MS = 60_000;

/**
 * The wait before the step runs again after a failed model request, or
 * undefined when the failure ends the Turn: it cannot work later, or the
 * step has used its last try.
 */
function modelRetryDelayMs(
  failure: ModelFailure,
  attempts: number,
  maxAttempts: number,
): number | undefined {
  if (!failure.retryable || attempts >= maxAttempts) {
    return undefined;
  }
  const backoffMs = MODEL_RETRY_BASE_DELAY_MS * 2 ** (attempts - 1);
  const delayMs = Math.min(
    MODEL_RETRY_MAX_DELAY_MS,
    Math.max(backoffMs, failure.retryAfterMs ?? 0),
  );
  // Turns that fail together in a provider outage would all come back at the
  // same moment. Jitter spreads them, and only adds, so a retry never comes
  // before the provider's Retry-After. It applies after the cap, or every
  // capped retry would land at once.
  return delayMs * (1 + Math.random() / 2);
}

/**
 * Reports a failed model request to Sentry under main's event name, and
 * returns the failure details that `endFailedTurn` stores.
 */
function captureModelFailure(failure: ModelFailure): TurnFailure {
  const eventId = logException(
    new ModelRequestError(failure),
    "agent.turn.provider_error",
    {
      ...modelFailureAttributes(failure),
      "app.ai.failure_reason": failure.kind,
    },
  );
  if (!eventId) {
    throw new Error("Sentry did not return an event ID for a model failure");
  }
  return {
    failureCode: "model_execution_failed",
    failureReason: failure.kind,
    eventId,
  };
}

/**
 * Runs `run`, the step and the prompt it builds, and aborts its signal when a
 * check finds that the lease is lost, or at `deadlineAtMs`. `stopped` says
 * why `run` threw its abort reason. After `lease_lost` the new lease holder
 * or the cancel owns the Turn, so this invocation writes nothing.
 */
async function whileLeased<T>(
  { executor }: Pick<EngineContext, "executor">,
  lease: TurnLease,
  deadlineAtMs: number,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<{ value: T } | { stopped: "lease_lost" | "deadline" }> {
  const abort = new AbortController();
  let checking = false;
  let failureLogged = false;
  const check = async () => {
    if (checking || abort.signal.aborted) {
      return;
    }
    checking = true;
    try {
      if (!(await holdsLease({ executor }, lease))) {
        abort.abort(new Error("The Turn was cancelled or taken over"));
      }
    } catch (error) {
      // A failed check proves nothing about the lease, so the step goes on.
      // The commit fence still discards it if the lease is lost.
      if (!failureLogged) {
        failureLogged = true;
        logException(error, "turn.lease_check.failed", {
          "app.turn.id": lease.turnId,
        });
      }
    } finally {
      checking = false;
    }
  };
  const timer = setInterval(() => void check(), LEASE_CHECK_INTERVAL_MS);
  timer.unref?.();
  const deadline = setTimeout(
    () => {
      if (!abort.signal.aborted) {
        logWarn("turn.step.deadline_reached", { "app.turn.id": lease.turnId });
        abort.abort(
          new StepDeadlineError("The invocation reached its deadline"),
        );
      }
    },
    Math.max(0, deadlineAtMs - Date.now()),
  );
  deadline.unref?.();
  try {
    return { value: await run(abort.signal) };
  } catch (error) {
    // runStep and assemblePrompt throw the abort reason when their signal
    // aborts. Another error after an abort may be a bug, but the step stops
    // anyway, so it is only logged.
    if (abort.signal.aborted) {
      if (error !== abort.signal.reason) {
        logException(error, "turn.step.error_after_abort", {
          "app.turn.id": lease.turnId,
        });
      }
      return {
        stopped:
          abort.signal.reason instanceof StepDeadlineError
            ? "deadline"
            : "lease_lost",
      };
    }
    throw error;
  } finally {
    clearInterval(timer);
    clearTimeout(deadline);
  }
}
