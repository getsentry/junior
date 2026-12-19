import {
  toToolDeclaration,
  type Message,
  type Tool,
} from "@earendil-works/pi-ai";
import { addAgentTurnUsage, type AgentTurnUsage } from "@/usage";
import type { EngineContext } from "@/core/engine-context";
import type { HistoryReplacement } from "@/core/history/items";
import { loadAgentHistory, type AgentHistoryEntry } from "@/core/history/read";
import type { ModelSettings } from "@/core/model/client";
import { ModelRequestError, type ModelFailure } from "@/core/model/failure";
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
  findUnreadInputs,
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
  commitHistoryReplacement,
  commitStep,
  findOpenTurn,
  releaseTurn,
  type ClaimedTurn,
  type TurnFailure,
} from "@/core/turn/state";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import { assistantVisibleText } from "@/core/turn/replies";
import { savePrompt } from "@/core/turn/save-prompt";
import { publishEndedTurns } from "@/core/turn/ended";
import { runStep, type ReportStep, type StepRequest } from "@/core/turn/step";
import { announceWait, expireWaits } from "@/core/turn/wait";
import { whileLeased } from "@/core/turn/lease-watch";
import { publishWake } from "@/core/turn/wake";
import { readEventCursor } from "@/thread-events/store";
import type { TurnStartFacts } from "@/core/turn/started";

export const STEP_DEADLINE_BUFFER_MS = 20_000;

export const MIN_STEP_BUDGET_MS = 120_000;

export type ModelCallRequest = {
  historyVersion: number;
  history: AgentHistoryEntry[];
  replacementSeq?: number;
  systemPrompt: string;
  baseSystemPrompt: string;
  newMessages: PromptMessage[];
  tools: Tool[];
  model: ModelSettings;
  session: string;
};

type HostStepRequest = StepRequest<PromptMessage> & {
  baseSystemPrompt: string;
};

export type AdvanceTurnOptions = {
  placement: PlacementRules;
  prompt: (turn: ClaimedTurn) => Promise<PromptLayout>;
  modelSettings: (turn: ClaimedTurn) => Promise<ModelSettings>;
  historyOmissions: (turn: ClaimedTurn) => Promise<ReadonlySet<number>>;
  tools: (
    turn: ClaimedTurn,
    inputs: TurnInputRecord[],
    wake: ToolsWake,
  ) => Promise<StepTools>;
  maxAttempts: number;
  maxModelAttempts: number;
  timeLimitMs: number;
  beforeInputsTaken?: (
    turn: ClaimedTurn,
    inputs: UnreadInput[],
  ) => Promise<TurnStartFacts>;
  recordInputMessages?: (
    turn: ClaimedTurn,
    inputs: UnreadInput[],
  ) => Promise<void>;
  afterInputsTaken?: (
    turn: ClaimedTurn,
    inputs: UnreadInput[],
  ) => Promise<void>;
  withStepContext?: <T>(turn: ClaimedTurn, run: () => Promise<T>) => Promise<T>;
  traceSection?: <T>(section: StepSection, run: () => Promise<T>) => Promise<T>;
  captureFailure?: CaptureFailure;
  reportStep?: ReportStep;
  beforeModelCall?: (
    turn: ClaimedTurn,
    request: ModelCallRequest,
    signal: AbortSignal,
  ) => Promise<{ replacement: HistoryReplacement } | undefined>;
};

export type StepSection = "prompt_assembly";

export type WakeOutcome =
  | "idle"
  | "ended"
  | "failed"
  | "waiting"
  | "yielded"
  | "lease_lost";

export type Wake = { threadId: string };

export type StepWake = { startSeq: number };

export type WakeBounds = StepWake & { deadlineAtMs: number };

export async function advanceThread(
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
    | "recordTurnsChanged"
    | "log"
  >,
  { threadId }: Wake,
  options: AdvanceTurnOptions,
): Promise<WakeOutcome> {
  const deadlineAtMs =
    Date.now() +
    Math.min(ctx.leaseMs - STEP_DEADLINE_BUFFER_MS, options.timeLimitMs);
  const bounds: WakeBounds = {
    deadlineAtMs,
    startSeq: (await readEventCursor(ctx.executor, threadId)).nextSeq,
  };
  await publishEndedTurns(ctx, threadId);
  await expireWaits(ctx, threadId);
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
  let next = passed(await runNextStep(ctx, threadId, bounds, options));
  while (
    typeof next !== "string" &&
    deadlineAtMs - Date.now() >= MIN_STEP_BUDGET_MS
  ) {
    next = passed(
      // oxlint-disable-next-line no-await-in-loop -- Each step runs on the history that the step before it committed.
      await runNextStep(ctx, threadId, bounds, options),
    );
  }
  if (typeof next !== "string") {
    await publishWake(ctx, threadId, {
      idempotencyKey:
        "ended" in next
          ? `yield:${next.ended}:ended`
          : `yield:${next.turnId}:${next.leaseEpoch}`,
    });
  }
  return failed ? "failed" : last;
}

type EndedTurn = { ended: string; failed: boolean };

type WaitingTurn = ClaimedTurn & { waiting: true };

type Pass =
  | ClaimedTurn
  | WaitingTurn
  | EndedTurn
  | "idle"
  | "yielded"
  | "lease_lost";

type EndContext = Pick<
  EngineContext,
  | "executor"
  | "queue"
  | "queueSecret"
  | "tracer"
  | "reportTurnEnded"
  | "recordTurnEnd"
  | "recordTurnsChanged"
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

export async function runNextStep(
  ctx: EndContext & Pick<EngineContext, "owner">,
  threadId: string,
  bounds: WakeBounds,
  options: AdvanceTurnOptions,
): Promise<Pass> {
  const { executor, queue, owner, queueSecret, tracer, reportTurnEnded, log } =
    ctx;
  const { deadlineAtMs } = bounds;
  await placeInputs(ctx, threadId, options.placement);
  const open = await findOpenTurn({ executor }, threadId);
  if (!open) {
    return "idle";
  }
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
    return await inStepContext(claim, async () => {
      try {
        const waiting = await findUnreadInputs({ executor }, claim.turnId);
        const startFacts =
          waiting.length > 0
            ? await options.beforeInputsTaken?.(claim, waiting)
            : undefined;
        const { recordInputMessages } = options;
        const unread = await takeUnreadInputs({ executor }, claim, {
          inputIds: new Set(waiting.map((input) => input.inputId)),
          startFacts,
          ...(recordInputMessages && {
            recordInputMessages: (taken) => recordInputMessages(claim, taken),
          }),
        });
        if (!unread) {
          return "lease_lost";
        }
        if (unread.length > 0) {
          await options.afterInputsTaken?.(claim, unread);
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
    const failed = findTurnFailedError(error);
    if (
      failed &&
      (await endFailedTurn(
        ctx,
        claim,
        failed.message,
        captureExecutionFailure(claim, failed, options.captureFailure),
        { prompt: [], messages: [] },
      ))
    ) {
      return await turnEnded(ctx, claim.turnId, true);
    }
    if (
      !failed &&
      claim.attempts >= options.maxAttempts &&
      (await endFailedTurn(
        ctx,
        claim,
        error instanceof Error ? error.message : String(error),
        captureAttemptsExhausted(
          claim,
          options.captureFailure,
          claim.attempts,
          { failureCode: "attempts_exhausted" },
        ),
        { prompt: [], messages: [] },
      ))
    ) {
      return await turnEnded(ctx, claim.turnId, true);
    }
    try {
      const released = await releaseTurn({ executor }, claim);
      if (released === "queued") {
        await publishWake(ctx, threadId, {
          idempotencyKey: `retry:${claim.turnId}:${claim.leaseEpoch}`,
        });
        return "yielded";
      }
      if (released === "cancelled") {
        await publishEndedTurns(
          { executor, queue, queueSecret, tracer, reportTurnEnded },
          threadId,
        );
      }
    } catch (releaseError) {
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
  options: AdvanceTurnOptions,
): Promise<Pass> {
  const {
    prompt,
    modelSettings,
    historyOmissions,
    tools,
    maxAttempts,
    maxModelAttempts,
    traceSection = (_section, run) => run(),
    captureFailure,
    reportStep,
    beforeModelCall,
  } = options;
  const { executor, queue, queueSecret, tracer, reportTurnEnded, log } = ctx;
  const [history, facts] = await Promise.all([
    historyOmissions(claim).then((omit) =>
      loadAgentHistory({ executor }, claim.threadId, omit),
    ),
    loadTurnStepFacts({ executor }, claim.turnId),
  ]);
  tracer.setActiveSpanAttributes({
    "app.turn.step_seq": claim.stepSeq,
    "gen_ai.conversation.id": claim.threadId,
  });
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
      const beforeRequest =
        beforeModelCall &&
        ((request: HostStepRequest, signal: AbortSignal) =>
          beforeModelCall(
            claim,
            {
              historyVersion: history.historyVersion,
              history: history.entries,
              ...(history.replacementSeq === undefined
                ? undefined
                : { replacementSeq: history.replacementSeq }),
              systemPrompt: request.systemPrompt,
              baseSystemPrompt: request.baseSystemPrompt,
              newMessages: request.newMessages,
              tools: stepTools.definitions.map(toToolDeclaration),
              model: request.model,
              session: history.session,
            },
            signal,
          ));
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
              session: history.session,
              replay: claim.attempts > 1,
              skipDanglingToolCalls: claim.stepSeq === 0,
              signal,
              deadlineAtMs,
              captureFailure,
              reportStep,
              beforeModelCall: beforeRequest,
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
    if (step.stopped === "deadline") {
      reportStep?.({
        kind: "deadline_reached",
        budgetMs: deadlineAtMs - startedAtMs,
        remainingMs: Math.max(0, deadlineAtMs - Date.now()),
      });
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
    case "history_replaced": {
      const committed = await commitHistoryReplacement(
        { executor },
        claim,
        result.replacement,
        history.historyVersion,
      );
      if (committed === "superseded") {
        return await turnEnded(ctx, claim.turnId, false);
      }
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
      if (committed === "continue") {
        return claim;
      }
      if (committed === "batch") {
        const bounds = { deadlineAtMs, startSeq };
        const next = { ...claim, stepSeq: claim.stepSeq + 1, attempts: 1 };
        return await runClaimedStep(
          ctx,
          next,
          { unread: [], bounds, startedAtMs },
          options,
        );
      }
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
        maxModelAttempts,
      );
      if (delayMs !== undefined) {
        const retried = await retryStep(ctx, claim, {
          delayMs,
          discarded: lost,
        });
        if (retried !== "queued") {
          return retried ?? "lease_lost";
        }
        reportStep?.({
          kind: "model_retrying",
          turnId: claim.turnId,
          failure: result.failure,
          attempt: claim.attempts,
        });
        return "yielded";
      }
      const failure = captureModelFailure(
        claim,
        result.failure,
        [
          ...history.entries
            .filter((entry) => entry.turnId === claim.turnId)
            .map((entry) => entry.message),
          result.reply,
        ],
        captureFailure,
      );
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

async function retryStep(
  ctx: EndContext,
  claim: ClaimedTurn,
  options: { delayMs?: number; discarded?: AgentTurnUsage | undefined } = {},
): Promise<"queued" | EndedTurn | undefined> {
  const { executor, queue, queueSecret, tracer } = ctx;
  const released = await releaseTurn({ executor }, claim, options);
  if (released === "queued") {
    await publishWake({ queue, queueSecret, tracer }, claim.threadId, {
      delayMs: options.delayMs,
    });
    return "queued";
  }
  return released ? await turnEnded(ctx, claim.turnId, false) : undefined;
}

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
      threadId: claim.threadId,
      turnId: claim.turnId,
      attempts,
    }),
  );
}

function captureModelFailure(
  claim: ClaimedTurn,
  failure: ModelFailure,
  messages: Message[],
  captureFailure: CaptureFailure | undefined,
): TurnFailure {
  return withReference(
    { failureCode: "model_failed", failureReason: failure.kind },
    captureFailure?.({
      kind: "model_failed",
      error: new ModelRequestError(failure),
      turnId: claim.turnId,
      failure,
      messages,
    }),
  );
}

function withReference(
  failure: TurnFailure,
  reference: string | undefined,
): TurnFailure {
  return reference ? { ...failure, eventId: reference } : failure;
}

function findTurnFailedError(error: unknown): TurnFailedError | undefined {
  for (let cause = error; cause instanceof Error; cause = cause.cause) {
    if (cause instanceof TurnFailedError) {
      return cause;
    }
  }
  return undefined;
}

const MODEL_RETRY_BASE_DELAY_MS = 2_000;
const MODEL_RETRY_MAX_DELAY_MS = 60_000;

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
  return delayMs * (1 + Math.random() / 2);
}
