// A wake runs a Conversation's Turn work in one invocation, as a loop: place
// the waiting inputs, claim the next Turn, run one step on the stored history,
// commit it, and repeat, also past the end of a Turn, until no Turn can run or
// the deadline nears and the loop yields to a new wake. A write that loses its
// lease changes nothing, so the loop stops and the new lease holder owns the
// Turn. While a step runs, the invocation aborts it when its lease is lost or
// at its deadline. A step that throws queues the Turn again with a new wake.
// A model request that fails in a way that can work later queues the Turn
// with `not_before` and a wake after a backoff. Both count toward
// `maxAttempts`: retries have no limit, so a claim past it fails the Turn.
// Host code that throws `TurnFailedError` ends the Turn as failed, with no
// retry. After a Turn ends, it sends the Turn-ended message and goes on to
// the next Turn. A Turn that waits gets the wake that its stored state calls
// for.
import { toToolDeclaration, type Tool } from "@earendil-works/pi-ai";
import { addAgentTurnUsage, type AgentTurnUsage } from "@/chat/usage";
import type { EngineContext } from "@/core/engine-context";
import type { HistoryReplacement } from "@/core/history/items";
import { loadAgentHistory, type AgentHistoryEntry } from "@/core/history/read";
import type { ModelSettings } from "@/core/model/client";
import {
  ModelRequestError,
  modelFailureAttributes,
  type ModelFailure,
} from "@/core/model/failure";
import { assemblePrompt, type PromptMessage } from "@/core/prompt/assemble";
import type { PromptLayout } from "@/core/prompt/layout";
import type { StepTools, ToolsWake } from "@/core/tool";
import {
  TIME_LIMIT_FAILURE_REASON,
  WORKER_LOST_FAILURE_REASON,
  TurnFailedError,
  type CaptureFailure,
} from "@/core/turn/failure";
import {
  findTurnInputs,
  type TurnInputRecord,
  type UnreadInput,
} from "@/core/turn/inbox";
import type { PlacementRules } from "@/core/turn/place";
import {
  billedUsage,
  endFailedTurn,
  placeInputs,
  reconcileTurn,
  takeUnreadInputs,
} from "@/core/turn/schedule";
import {
  claimTurn,
  commitCompaction,
  commitStep,
  findOpenTurn,
  holdsLease,
  releaseTurn,
  type ClaimedTurn,
  type TurnFailure,
  type TurnLease,
} from "@/core/turn/state";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import { assistantVisibleText } from "@/core/turn/replies";
import { savePrompt } from "@/core/turn/save-prompt";
import { publishEndedTurns } from "@/core/turn/ended";
import {
  runStep,
  StepDeadlineError,
  type ReportStep,
  type StepRequest,
} from "@/core/turn/step";
import { announceWait, expireWaits } from "@/core/turn/wait";
import { publishWake } from "@/core/turn/wake";
import { readEventCursor } from "@/conversation-events/store";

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

/** What the host decides a compaction on, before one model request. */
export type CompactionRequest = {
  /** The History version that `history` belongs to. */
  historyVersion: number;
  history: AgentHistoryEntry[];
  /** The request's system prompt, with the history's system message in it. */
  systemPrompt: string;
  /** The layout's system prompt, before that fold. */
  baseSystemPrompt: string;
  /** The step's new messages. A compacted step stores none of them. */
  newMessages: PromptMessage[];
  /** The tool declarations that the request sends. */
  tools: Tool[];
  model: ModelSettings;
  /** The model session of the step's requests. */
  session: string;
  /**
   * The provider-measured input of this step's last request, whose final
   * reply was stale. It counted `history` and the request overhead, but not
   * `newMessages`. Null when no reply was dropped.
   */
  staleReplyInputTokens: number | null;
};

/** A step's model request, as `assemblePrompt` builds it. */
type HostStepRequest = StepRequest<PromptMessage> & {
  baseSystemPrompt: string;
};

/** What the host gives `advanceConversation` to run its steps. */
export type AdvanceTurnOptions = {
  /** Decide which waiting inputs wait, drop or take a Turn, at each pass. */
  placement: PlacementRules;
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
   * Gives the seqs of the replies that the model must not read, such as
   * replies that their Destination refused, at each step. Core leaves out
   * only tool-free assistant messages (`loadAgentHistory`).
   */
  historyOmissions: (turn: ClaimedTurn) => Promise<ReadonlySet<number>>;
  /**
   * Gives the tools of one step of the claimed Turn, from the Turn and all of
   * its inputs, in its wake. Core closes them when the step ends.
   */
  tools: (
    turn: ClaimedTurn,
    inputs: TurnInputRecord[],
    wake: ToolsWake,
  ) => Promise<StepTools>;
  /**
   * Caps the tries of one step, both the retries of a failed invocation and
   * of a failed model request. A commit resets `attempts`, so the cap does
   * not limit the steps of a Turn.
   */
  maxAttempts: number;
  /**
   * The longest time that one `advanceConversation` call runs steps. Its
   * deadline is this long after it starts, or `STEP_DEADLINE_BUFFER_MS`
   * before its lease ends when that comes first.
   */
  timeLimitMs: number;
  /**
   * Called before a step that reads inputs, with the inputs that were unread
   * at its claim, before the commit that reads them, so the host can write
   * its own rows for them first. It must be safe to run again.
   */
  beforeInputsRead?: (
    turn: ClaimedTurn,
    inputs: UnreadInput[],
  ) => Promise<void>;
  /** Runs one step inside a host-provided context. */
  withStepContext?: <T>(turn: ClaimedTurn, run: () => Promise<T>) => Promise<T>;
  /** Runs one part of a step, named by `section`, inside a host context. */
  traceSection?: <T>(section: StepSection, run: () => Promise<T>) => Promise<T>;
  captureFailure?: CaptureFailure;
  reportStep?: ReportStep;
  /**
   * Called before each model request with what it would send. A History
   * replacement that it gives is committed instead of the request, and the
   * Turn's next step runs on the new history. Core does not call it when the
   * current History version has no item after its replacement.
   */
  compactHistory?: (
    turn: ClaimedTurn,
    request: CompactionRequest,
    signal: AbortSignal,
  ) => Promise<HistoryReplacement | undefined>;
};

/**
 * A part of a step that the host can run in its own context.
 * `prompt_assembly` builds a model request's prompt and reads its model
 * settings.
 */
export type StepSection = "prompt_assembly";

/**
 * How a wake ended. `failed`: a Turn failed during it. Otherwise the last
 * pass that ran a step: `ended` (its Turn ended), `waiting` (its Turn
 * waits), `yielded` (its Turn has more to run in a later wake) or
 * `lease_lost`. `idle`: no pass ran a step.
 */
export type WakeOutcome =
  | "idle"
  | "ended"
  | "failed"
  | "waiting"
  | "yielded"
  | "lease_lost";

/** A wake that the queue delivers. */
export type Wake = { conversationId: string };

/**
 * The wake that a step runs in. `startSeq` is the seq of the Conversation's
 * next Event when the wake started, so a step can read the Events of its
 * own wake, as main's run reads the state of its own slice.
 */
export type StepWake = { startSeq: number };

/** The bounds of one wake's passes: its deadline, and the wake itself. */
export type WakeBounds = StepWake & { deadlineAtMs: number };

/**
 * Runs the Turn work of one wake: passes of `runNextStep`, one after another,
 * through the Conversation's Turns in order, until no Turn can run. It
 * yields to a new wake when less than `MIN_STEP_BUDGET_MS` is left before
 * the deadline.
 */
export async function advanceConversation(
  ctx: Pick<
    EngineContext,
    | "executor"
    | "queue"
    | "queueSecret"
    | "tracer"
    | "owner"
    | "leaseMs"
    | "reportTurnEnded"
    | "recordTurnEnd"
    | "log"
  >,
  { conversationId }: Wake,
  options: AdvanceTurnOptions,
): Promise<WakeOutcome> {
  const deadlineAtMs =
    Date.now() +
    Math.min(ctx.leaseMs - STEP_DEADLINE_BUFFER_MS, options.timeLimitMs);
  const bounds: WakeBounds = {
    deadlineAtMs,
    startSeq: (await readEventCursor(ctx.executor, conversationId)).nextSeq,
  };
  // An earlier wake or path can end a Turn and fail to send its Turn-ended
  // message. Most wakes find none.
  await publishEndedTurns(ctx, conversationId);
  // A wait's own wake comes at its `wait_until`.
  await expireWaits(ctx, conversationId);
  let failed = false;
  let last: WakeOutcome = "idle";
  const passed = (pass: Pass): Pass => {
    if (typeof pass === "string") {
      last = pass === "idle" ? last : pass;
    } else if ("ended" in pass) {
      failed ||= pass.failed;
      last = "ended";
    } else {
      last = "waiting" in pass ? "waiting" : "yielded";
    }
    return pass;
  };
  // The first pass always runs: the invocation starts with its full budget.
  let next = passed(await runNextStep(ctx, conversationId, bounds, options));
  while (
    typeof next !== "string" &&
    deadlineAtMs - Date.now() >= MIN_STEP_BUDGET_MS
  ) {
    next = passed(
      // oxlint-disable-next-line no-await-in-loop -- Each step runs on the history that the step before it committed.
      await runNextStep(ctx, conversationId, bounds, options),
    );
  }
  if (typeof next !== "string") {
    // The next pass places the inputs that waited behind an ended Turn, so
    // the wake goes out even when no Turn is queued. The lease epoch moves
    // at each claim, so a step that runs again, such as after a stale
    // reply, still gets its own wake.
    await publishWake(ctx, conversationId, {
      idempotencyKey:
        "ended" in next
          ? `yield:${next.ended}:ended`
          : `yield:${next.turnId}:${next.leaseEpoch}`,
    });
  }
  return failed ? "failed" : last;
}

/**
 * A Turn that a pass ended. The pass sent its Turn-ended message, and the
 * loop places the waiting inputs and runs the next Turn, so it sent no wake.
 */
type EndedTurn = { ended: string; failed: boolean };

/** A Turn that a pass made wait. The loop goes on to the next Turn. */
type WaitingTurn = ClaimedTurn & { waiting: true };

/**
 * What one pass did: the claim of a Turn queued for its next step, a Turn
 * that waits or ended, or why the loop stops. `idle`: no Turn could be
 * claimed. `yielded`: the Turn runs again in a later wake.
 */
type Pass =
  | ClaimedTurn
  | WaitingTurn
  | EndedTurn
  | "idle"
  | "yielded"
  | "lease_lost";

/**
 * What the paths that end a Turn need: the commit and the host's facts in
 * it, its message, its report.
 */
type EndContext = Pick<
  EngineContext,
  | "executor"
  | "queue"
  | "queueSecret"
  | "tracer"
  | "reportTurnEnded"
  | "recordTurnEnd"
  | "log"
>;

async function turnEnded(
  ctx: EndContext,
  turnId: string,
  failed: boolean,
): Promise<EndedTurn> {
  await reconcileTurn(ctx, turnId, { wake: false });
  return { ended: turnId, failed };
}

/**
 * One pass of the loop: places the waiting inputs, then claims the
 * Conversation's next Turn and runs one step of it, which must end by
 * `bounds.deadlineAtMs`, and says what the pass did.
 */
export async function runNextStep(
  ctx: EndContext & Pick<EngineContext, "owner">,
  conversationId: string,
  bounds: WakeBounds,
  options: AdvanceTurnOptions,
): Promise<Pass> {
  const { executor, queue, owner, queueSecret, tracer, reportTurnEnded, log } =
    ctx;
  const { deadlineAtMs } = bounds;
  await placeInputs(
    { executor, queue, queueSecret, tracer, reportTurnEnded },
    conversationId,
    options.placement,
  );
  const open = await findOpenTurn({ executor }, conversationId);
  if (!open) {
    return "idle";
  }
  // The lease ends with the invocation, so a crash frees the Turn then.
  const leaseMs = Math.max(
    0,
    deadlineAtMs + STEP_DEADLINE_BUFFER_MS - Date.now(),
  );
  const claim = await claimTurn({ executor, owner, leaseMs }, open.turnId);
  if (!claim) {
    return "idle";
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
        // Turn. Its model request saves them before the model call, and a
        // failed Turn moves only inputs that came after its last claim.
        const unread = await takeUnreadInputs({ executor }, claim);
        if (!unread) {
          return "lease_lost";
        }
        if (claim.attempts > options.maxAttempts) {
          return (await endFailedTurn(
            ctx,
            claim,
            "attempts_exhausted",
            captureAttemptsExhausted(
              claim,
              options.captureFailure,
              claim.attempts - 1,
              {
                failureCode: "attempts_exhausted",
                ...(claim.tookOverExpiredLease
                  ? { failureReason: WORKER_LOST_FAILURE_REASON }
                  : undefined),
              },
            ),
            { prompt: [], messages: [] },
          ))
            ? await turnEnded(ctx, claim.turnId, true)
            : "lease_lost";
        }
        return await runClaimedStep(
          ctx,
          claim,
          { unread, bounds, startedAtMs },
          options,
        );
      } catch (error) {
        // Inside the step's context, so the report carries it.
        options.captureFailure?.({
          kind: "step_error",
          error,
          turnId: claim.turnId,
          elapsedMs: Date.now() - startedAtMs,
        });
        throw error;
      }
    });
  } catch (error) {
    // With a live lease, a retry would claim nothing and the Turn would stay
    // running.
    try {
      const released = await releaseTurn({ executor }, claim);
      // The step reported the error. A new wake retries the queued Turn now,
      // as main's worker does, and not when the visibility timeout of this
      // wake ends.
      if (released === "queued") {
        await publishWake(ctx, conversationId, {
          idempotencyKey: `retry:${claim.turnId}:${claim.leaseEpoch}`,
        });
        return "yielded";
      }
      // A superseded Turn ends here. A failed send is sent again by the
      // retry of the wake.
      if (released === "cancelled") {
        await publishEndedTurns(
          { executor, queue, queueSecret, tracer, reportTurnEnded },
          conversationId,
        );
      }
    } catch (releaseError) {
      // The first error caused the failure, so it reaches the caller. The
      // lease expires, and then a retry can claim the Turn.
      log.exception(releaseError, "turn.release.failed", {
        "app.turn.id": claim.turnId,
      });
    }
    throw error;
  }
}

async function runClaimedStep(
  ctx: EndContext,
  claim: ClaimedTurn,
  {
    unread,
    bounds: { deadlineAtMs, startSeq },
    startedAtMs,
  }: { unread: UnreadInput[]; bounds: WakeBounds; startedAtMs: number },
  {
    prompt,
    modelSettings,
    historyOmissions,
    tools,
    maxAttempts,
    beforeInputsRead,
    traceSection = (_section, run) => run(),
    captureFailure,
    reportStep,
    compactHistory,
  }: AdvanceTurnOptions,
): Promise<Pass> {
  const { executor, queue, queueSecret, tracer, reportTurnEnded, log } = ctx;
  if (unread.length > 0) {
    await beforeInputsRead?.(claim, unread);
  }
  const [history, facts] = await Promise.all([
    historyOmissions(claim).then((omit) =>
      loadAgentHistory({ executor }, claim.conversationId, omit),
    ),
    loadTurnStepFacts({ executor }, claim.turnId),
  ]);
  tracer.setActiveSpanAttributes({
    "app.turn.step_seq": claim.stepSeq,
    "gen_ai.conversation.id": claim.conversationId,
  });
  // The step's assembled prompt. A failure in compaction comes before the
  // save, so the end commit writes it, as main saves its input before it
  // compacts. After the save, its idempotency keys make that write a no-op.
  let assembledPrompt: PromptMessage[] = [];
  const step = await endTurnOnTurnFailedError(
    ctx,
    claim,
    captureFailure,
    () => assembledPrompt,
    async () => {
      const stepTools = await tools(
        claim,
        await findTurnInputs({ executor }, claim.turnId),
        { startSeq, history: history.entries.map((entry) => entry.message) },
      );
      // A replacement with nothing after it is already as short as the host
      // makes it, so compacting it again would not end.
      const compact =
        compactHistory && history.itemsAfterReplacement !== 0
          ? (request: HostStepRequest, signal: AbortSignal) =>
              compactHistory(
                claim,
                {
                  historyVersion: history.historyVersion,
                  history: history.entries,
                  systemPrompt: request.systemPrompt,
                  baseSystemPrompt: request.baseSystemPrompt,
                  newMessages: request.newMessages,
                  tools: stepTools.definitions.map(toToolDeclaration),
                  model: request.model,
                  session: history.session,
                  staleReplyInputTokens: claim.staleReplyInputTokens,
                },
                signal,
              )
          : undefined;
      const messages = history.entries.map((entry) => entry.message);
      try {
        return await whileLeased(
          { executor, log },
          claim,
          deadlineAtMs,
          (signal, leaseLost) =>
            runStep<PromptMessage, HostStepRequest>({
              log,
              tracer,
              history: messages,
              // Only a model request picks and builds the prompt and reads the
              // model settings. A tool batch must follow its tool calls, so the
              // inputs wait for the model request after the batch.
              request: () =>
                traceSection("prompt_assembly", async () => {
                  const wait = await stepTools.waitBeforeRequest(signal);
                  if (wait) return { wait };
                  const assembled = await assemblePrompt(
                    await prompt(claim),
                    { turn: claim, history: messages, inputs: unread },
                    { signal },
                  );
                  assembledPrompt = assembled.newMessages;
                  // The step after a wait can follow other Turns' replies.
                  // With no host message after them, the model has nothing
                  // to answer.
                  if (
                    claim.resumedFrom.length > 0 &&
                    assembled.messages.at(-1)?.role === "assistant"
                  ) {
                    throw new TurnFailedError(
                      "The Turn resumed after a wait, but no prompt message follows the last reply",
                      { failureCode: "step_failed" },
                    );
                  }
                  return { ...assembled, model: await modelSettings(claim) };
                }),
              tools: stepTools.definitions,
              hooks: stepTools.hooks,
              onTextStop: stepTools.onTextStop,
              onSilentEnd: stepTools.onSilentEnd,
              afterReply: stepTools.afterReply,
              facts,
              client: stepTools.client,
              // A fork's requests continue its source's session, whose
              // cached prefix is the fork's inherited history.
              session: history.session,
              // A later claim of the same step means an earlier attempt did not
              // commit.
              replay: claim.attempts > 1,
              // Tool calls pending at a Turn's first step belong to an earlier
              // Turn.
              skipDanglingToolCalls: claim.stepSeq === 0,
              signal,
              deadlineAtMs,
              captureFailure,
              reportStep,
              compact,
              save: async (newMessages) => {
                if (!(await savePrompt(ctx, claim, newMessages))) {
                  leaseLost();
                  signal.throwIfAborted();
                }
              },
            }),
        );
      } finally {
        await stepTools.close();
      }
    },
  );
  if (!step) {
    return "lease_lost";
  }
  if ("ended" in step) {
    return step;
  }
  if ("stopped" in step) {
    // A model request that the deadline cut off is not the model's failure,
    // so it runs again with no backoff. Each try counts toward
    // `maxAttempts`, so a request that never fits in an invocation fails the
    // Turn instead of running without end.
    if (step.stopped === "deadline") {
      reportStep?.({
        kind: "deadline_reached",
        budgetMs: deadlineAtMs - startedAtMs,
        remainingMs: Math.max(0, deadlineAtMs - Date.now()),
      });
      // The last try ends the Turn now, so the host knows the time limit
      // used up its tries.
      if (claim.attempts >= maxAttempts) {
        return (await endFailedTurn(
          ctx,
          claim,
          "attempts_exhausted",
          captureAttemptsExhausted(claim, captureFailure, claim.attempts, {
            failureCode: "attempts_exhausted",
            failureReason: TIME_LIMIT_FAILURE_REASON,
          }),
          { prompt: assembledPrompt, messages: [] },
        ))
          ? await turnEnded(ctx, claim.turnId, true)
          : "lease_lost";
      }
      const retried = await retryStep(ctx, claim);
      return retried === "queued" ? "yielded" : (retried ?? "lease_lost");
    }
    return "lease_lost";
  }
  const { result, newMessages, afterReply, dropped } = step.value;
  const discarded = dropped.reduce<AgentTurnUsage | undefined>(
    (sum, reply) => addAgentTurnUsage(sum, billedUsage(reply)),
    undefined,
  );
  switch (result.outcome) {
    case "compacted": {
      const committed = await commitCompaction(
        { executor },
        claim,
        result.replacement,
        history.historyVersion,
      );
      if (committed === "superseded") {
        return await turnEnded(ctx, claim.turnId, false);
      }
      // A queued Turn's next step runs in this loop, so it needs no wake.
      return committed ? claim : "lease_lost";
    }
    case "continue":
    case "completed":
    case "waiting":
    case "waiting_before_request": {
      const committed = await commitStep(
        ctx,
        claim,
        result,
        newMessages,
        afterReply,
        { discarded, facts: step.value.facts },
      );
      // A queued Turn's next step runs in this loop, so it needs no wake.
      if (committed === "continue" || committed === "stale") {
        return claim;
      }
      // The loop goes on to the next Turn. The claim's lease epoch keys the
      // wake of a yield.
      if (typeof committed === "object" && "wait" in result) {
        await announceWait(
          { executor, queue, queueSecret, tracer, reportTurnEnded },
          claim,
          {
            untilMs: result.wait.untilMs,
            cancelled: committed.cancelled,
          },
        );
        return { ...claim, waiting: true };
      }
      return committed
        ? await turnEnded(ctx, claim.turnId, false)
        : "lease_lost";
    }
    case "failed": {
      const lost = addAgentTurnUsage(discarded, billedUsage(result.reply));
      const delayMs = modelRetryDelayMs(
        result.failure,
        claim.attempts,
        maxAttempts,
      );
      if (delayMs !== undefined) {
        const retried = await retryStep(ctx, claim, {
          delayMs,
          discarded: lost,
        });
        if (retried !== "queued") {
          return retried ?? "lease_lost";
        }
        log.warn("agent.turn.provider.retrying", {
          ...modelFailureAttributes(result.failure),
          "app.ai.provider_error.retry_attempt": claim.attempts,
          "app.turn.id": claim.turnId,
        });
        return "yielded";
      }
      // The capture comes before the commit. A crash between the two runs
      // the step again, so a failure that repeats is captured twice.
      const failure = captureModelFailure(
        claim,
        result.failure,
        captureFailure,
      );
      // Text that the output limit cut off is no reply, so nobody sees it.
      const cutOff = result.failure.kind === "cut_off_output";
      const failedText = cutOff ? "" : assistantVisibleText(result.reply);
      const errorText = cutOff ? "" : (result.reply.errorMessage ?? "");
      return (await endFailedTurn(ctx, claim, result.failure.message, failure, {
        discarded: lost,
        prompt: [],
        messages: [],
        facts: [
          ...(failedText
            ? [{ kind: "failed_reply" as const, text: failedText }]
            : []),
          ...(errorText
            ? [{ kind: "failed_reply_error" as const, text: errorText }]
            : []),
        ],
      }))
        ? await turnEnded(ctx, claim.turnId, true)
        : "lease_lost";
    }
    case "failed_after_batch":
      // The batch's results stay in history, so the next Turn sees them.
      return (await endFailedTurn(ctx, claim, result.reason, result.failure, {
        prompt: [],
        messages: result.messages,
      }))
        ? await turnEnded(ctx, claim.turnId, true)
        : "lease_lost";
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
  ctx: EndContext,
  claim: ClaimedTurn,
  options: { delayMs?: number; discarded?: AgentTurnUsage | undefined } = {},
): Promise<"queued" | EndedTurn | undefined> {
  const { executor, queue, queueSecret, tracer } = ctx;
  const released = await releaseTurn({ executor }, claim, options);
  if (released === "queued") {
    await publishWake({ queue, queueSecret, tracer }, claim.conversationId, {
      delayMs: options.delayMs,
    });
    return "queued";
  }
  return released ? await turnEnded(ctx, claim.turnId, false) : undefined;
}

/**
 * Runs `run`, the step and the host code it calls. A `TurnFailedError` from
 * the host ends the Turn as failed with its failure and `prompt`, and gives
 * the ended Turn, or undefined when the lease is lost. Other errors reach
 * `runNextStep`, which releases the lease for a retry.
 */
async function endTurnOnTurnFailedError<T>(
  ctx: EndContext,
  claim: ClaimedTurn,
  captureFailure: CaptureFailure | undefined,
  prompt: () => PromptMessage[],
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
      ctx,
      claim,
      failed.message,
      captureExecutionFailure(claim, failed, captureFailure),
      { prompt: prompt(), messages: [] },
    ))
      ? await turnEnded(ctx, claim.turnId, true)
      : undefined;
  }
}

/**
 * The failure of a host's `TurnFailedError`. One with no reference, which
 * the host did not report, is reported now.
 */
function captureExecutionFailure(
  claim: ClaimedTurn,
  failed: TurnFailedError,
  captureFailure: CaptureFailure | undefined,
): TurnFailure {
  const { failure } = failed;
  if (failure.eventId) {
    return failure;
  }
  return withReference(
    failure,
    captureFailure?.({
      kind: "host_failed",
      error: failed,
      turnId: claim.turnId,
    }),
  );
}

/** The failure of a Turn whose step failed on each of its `attempts`. */
function captureAttemptsExhausted(
  claim: ClaimedTurn,
  captureFailure: CaptureFailure | undefined,
  attempts: number,
  failure: TurnFailure,
): TurnFailure {
  return withReference(
    failure,
    captureFailure?.({
      kind: "attempts_exhausted",
      conversationId: claim.conversationId,
      turnId: claim.turnId,
      attempts,
    }),
  );
}

/** A failed model request's stored failure, with the host's reference. */
function captureModelFailure(
  claim: ClaimedTurn,
  failure: ModelFailure,
  captureFailure: CaptureFailure | undefined,
): TurnFailure {
  return withReference(
    { failureCode: "model_failed", failureReason: failure.kind },
    captureFailure?.({
      kind: "model_failed",
      error: new ModelRequestError(failure),
      turnId: claim.turnId,
      failure,
    }),
  );
}

function withReference(
  failure: TurnFailure,
  reference: string | undefined,
): TurnFailure {
  return reference ? { ...failure, eventId: reference } : failure;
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
 * Runs `run`, the step and the prompt it builds, and aborts its signal when a
 * check or `run`'s `leaseLost` finds that the lease is lost, or at
 * `deadlineAtMs`. `stopped` says why `run` threw its abort reason. After
 * `lease_lost` the new lease holder or the cancel owns the Turn, so this
 * invocation writes nothing.
 */
async function whileLeased<T>(
  { executor, log }: Pick<EngineContext, "executor" | "log">,
  lease: TurnLease,
  deadlineAtMs: number,
  run: (signal: AbortSignal, leaseLost: () => void) => Promise<T>,
): Promise<{ value: T } | { stopped: "lease_lost" | "deadline" }> {
  const abort = new AbortController();
  const leaseLost = () =>
    abort.abort(new Error("The Turn was cancelled or taken over"));
  let checking = false;
  let failureLogged = false;
  const check = async () => {
    if (checking || abort.signal.aborted) {
      return;
    }
    checking = true;
    try {
      if (!(await holdsLease({ executor }, lease))) {
        leaseLost();
      }
    } catch (error) {
      // A failed check proves nothing about the lease, so the step goes on.
      // The commit fence still discards it if the lease is lost.
      if (!failureLogged) {
        failureLogged = true;
        log.exception(error, "turn.lease_check.failed", {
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
        log.warn("turn.step.deadline_reached", { "app.turn.id": lease.turnId });
        abort.abort(
          new StepDeadlineError("The invocation reached its deadline"),
        );
      }
    },
    Math.max(0, deadlineAtMs - Date.now()),
  );
  deadline.unref?.();
  try {
    return { value: await run(abort.signal, leaseLost) };
  } catch (error) {
    // runStep and assemblePrompt throw the abort reason when their signal
    // aborts. Another error after an abort may be a bug, but the step stops
    // anyway, so it is only logged.
    if (abort.signal.aborted) {
      if (error !== abort.signal.reason) {
        log.exception(error, "turn.step.error_after_abort", {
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
