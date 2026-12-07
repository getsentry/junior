// One step of a Turn: one model request, or one batch of tool calls. A step
// keeps no state of its own. It reads the history, does one thing, and returns
// the messages to append. The caller owns the lease, the commit, and the next
// step, so a step that runs again after a crash sees the same history.
import {
  toToolDeclaration,
  validateToolArguments,
  type AssistantMessage,
  type JsonObject,
  type Message,
  type ToolCall,
  type ToolResultMessage,
  type UserMessage,
} from "@earendil-works/pi-ai";
import type { EngineLogger } from "@/core/engine-context";
import type { HistoryReplacement } from "@/core/history/items";
import type { ModelClient, ModelSettings } from "@/core/model/client";
import type { ModelFailure } from "@/core/model/failure";
import type { EngineTracer, Span } from "@/core/telemetry";
import type { CaptureFailure, ModelRetry } from "@/core/turn/failure";
import type { TurnFailure } from "@/core/turn/state";
import type { StepFact } from "@/core/turn/step-facts";
import { assistantVisibleText } from "@/core/turn/replies";
import type {
  StepTools,
  ToolExecutionHooks,
  ToolDefinition,
  ToolResult,
} from "@/core/tool";

/**
 * The model request of a step: the system prompt, the messages with the new
 * ones at the end, the model settings, and the new messages in the caller's
 * own form, which the step returns with its result.
 */
export type StepRequest<T> = {
  systemPrompt: string;
  messages: Message[];
  model: ModelSettings;
  newMessages: T[];
};

export type StepInput<T, R extends StepRequest<T> = StepRequest<T>> = {
  /** The Conversation history, without the new messages. */
  history: Message[];
  /**
   * Builds the model request. The step calls it only for a model request: a
   * tool batch must follow its tool calls directly, so it adds no messages.
   */
  request: () => Promise<R | { wait: TurnWait }>;
  tools: ToolDefinition[];
  hooks?: ToolExecutionHooks;
  onTextStop?: StepTools["onTextStop"];
  onSilentEnd: StepTools["onSilentEnd"];
  afterReply: StepTools["afterReply"];
  /** The facts that the Turn's committed steps stored. */
  facts: StepFact[];
  client: ModelClient;
  /** The Conversation id, which keeps its model requests in one session. */
  session: string;
  /**
   * True when an earlier attempt at this step did not commit, so its tool
   * calls may have run.
   */
  replay: boolean;
  /**
   * True when the pending tool calls belong to an earlier Turn that ended
   * before their results. The step runs none of them and closes each with an
   * error result, so the next step is a model request.
   */
  skipDanglingToolCalls: boolean;
  /**
   * Aborts when the lease is lost or when the invocation reaches
   * `deadlineAtMs`. A deadline abort has a `StepDeadlineError` reason.
   */
  signal: AbortSignal;
  /** When the invocation stops the step, in epoch milliseconds. */
  deadlineAtMs: number;
  /** Reports a tool call that threw. */
  captureFailure?: CaptureFailure;
  /** Receives the facts of the step. */
  reportStep?: ReportStep;
  /** Where the step records a hook that fails after its deadline. */
  log: EngineLogger;
  /** Records the span of each tool call. */
  tracer: EngineTracer;
  /**
   * Saves the new messages of a model request that is not compacted, before
   * the model call. It throws the abort reason when the lease is lost.
   */
  save?: (newMessages: T[]) => Promise<void>;
  /**
   * Called with a model request before it is sent. A History replacement
   * that it gives is the step's result instead of the request.
   */
  compact?: (
    request: R,
    signal: AbortSignal,
  ) => Promise<HistoryReplacement | undefined>;
};

/** What a tool batch reads of its step's input. */
type ToolBatchInput = Omit<StepInput<unknown>, "request" | "compact" | "save">;

/**
 * Facts about one step for the host. `tool_batch`: the step ran the tool
 * calls of one model message, one at a time when `sequentialToolNames` has
 * any names. `deadline_reached`: the invocation's deadline cut off the
 * step's model request, so the step runs again.
 */
export type StepFacts =
  | { kind: "tool_batch"; callCount: number; sequentialToolNames: string[] }
  | { kind: "deadline_reached"; budgetMs: number; remainingMs: number }
  | ModelRetry;

/** Receives the facts of a step, inside the step's host context. */
export type ReportStep = (facts: StepFacts) => void;

/**
 * The abort reason of a step that reached its invocation's deadline with the
 * lease held. A tool batch then ends its unfinished calls with timeout
 * results, so the step can commit. Any other reason means the lease is lost.
 */
export class StepDeadlineError extends Error {}

/**
 * What a waiting Turn waits on: any of `reasons`, until `untilMs`. With no
 * `untilMs`, the wait does not expire.
 */
export type TurnWait = { reasons: string[]; untilMs?: number };

/**
 * What the step adds to the history, and what the Turn does next. `continue`
 * runs another step; `completed` ends the Turn. `waiting`: the tools ask it
 * to wait, after a batch or before the request (`waiting_before_request`).
 * `failed_after_batch`: a batch failed it. `failed`: the request failed, or
 * its `reply` is cut off or empty. `compacted`: a History replacement.
 */
export type StepResult =
  | { outcome: "compacted"; replacement: HistoryReplacement }
  | {
      outcome: "continue" | "completed";
      messages: Array<AssistantMessage | ToolResultMessage>;
    }
  | { outcome: "waiting"; messages: ToolResultMessage[]; wait: TurnWait }
  | { outcome: "waiting_before_request"; wait: TurnWait }
  | { outcome: "failed"; reply: AssistantMessage; failure: ModelFailure }
  | {
      outcome: "failed_after_batch";
      messages: ToolResultMessage[];
      reason: string;
      failure: TurnFailure;
    };

/**
 * Runs one step of a Turn: the pending tool calls if there are any, else one
 * model request. Only a model request calls `request`, and the step returns
 * its new messages. A tool batch returns none. `afterReply` holds the host
 * messages that go after the step's messages, and `facts` the new facts
 * that the step commits about its Turn.
 */
export async function runStep<T, R extends StepRequest<T>>(
  input: StepInput<T, R>,
): Promise<{
  result: StepResult;
  newMessages: T[];
  afterReply: UserMessage[];
  facts: StepFact[];
  /** Replies that the step dropped, such as a refused or an empty one. */
  dropped: AssistantMessage[];
}> {
  const pending = collectPendingToolCalls(input.history);
  if (pending.calls.length > 0) {
    const { result, facts } = await continueSilentBatch(
      await runToolCalls(pending, input),
      input,
    );
    return {
      result,
      newMessages: [],
      afterReply: await afterBatch(result, input),
      facts,
      dropped: [],
    };
  }
  const request = await input.request();
  if ("wait" in request) {
    return {
      result: { outcome: "waiting_before_request", wait: request.wait },
      newMessages: [],
      afterReply: [],
      facts: [],
      dropped: [],
    };
  }
  if (request.messages.at(-1)?.role === "assistant") {
    throw new Error("The history ends with a reply, so the Turn has no step");
  }
  if (input.compact) {
    const replacement = await input.compact(request, input.signal);
    input.signal.throwIfAborted();
    if (replacement) {
      return {
        result: { outcome: "compacted", replacement },
        newMessages: [],
        afterReply: [],
        facts: [],
        dropped: [],
      };
    }
  }
  if (input.save && request.newMessages.length > 0) {
    await input.save(request.newMessages);
  }
  const { result, facts, dropped } = await requestWithFallback(request, input);
  return {
    result,
    newMessages: request.newMessages,
    afterReply: await afterTextReply(result, request.messages, input),
    facts,
    dropped,
  };
}

type ModelOutcome = {
  result: StepResult;
  facts: StepFact[];
  dropped: AssistantMessage[];
};

// As main (chat/agent/index.ts:1703), a refused request gets one more try on
// the refusal fallback model, and the refused reply is dropped. Main keeps
// the fallback for the rest of its run (index.ts:1713), core for the Turn.
async function requestWithFallback(
  request: StepRequest<unknown>,
  input: ModelInput & Pick<StepInput<unknown>, "log">,
): Promise<ModelOutcome> {
  const active = input.facts
    .filter((fact) => fact.kind === "refusal_fallback")
    .at(-1);
  if (active) {
    return await requestModel(
      { ...request, model: { ...request.model, id: active.modelId } },
      input,
    );
  }
  const first = await requestModel(request, input);
  const fallbackId = request.model.refusalFallbackId;
  if (
    first.result.outcome !== "failed" ||
    first.result.failure.kind !== "content_policy" ||
    !fallbackId ||
    input.signal.aborted
  ) {
    return first;
  }
  input.log.warn("agent.turn.refusal_fallback", {
    "gen_ai.request.model": request.model.id,
    "app.ai.refusal_fallback.model": fallbackId,
  });
  const next = await requestModel(
    { ...request, model: { ...request.model, id: fallbackId } },
    input,
  );
  return {
    result: next.result,
    facts: [{ kind: "refusal_fallback", modelId: fallbackId }, ...next.facts],
    dropped: [first.result.reply, ...next.dropped],
  };
}

// A reply with tool calls gets its host messages after its tool batch, as
// only tool results may follow it.
async function afterTextReply(
  result: StepResult,
  messages: Message[],
  { afterReply, signal }: Pick<StepInput<unknown>, "afterReply" | "signal">,
): Promise<UserMessage[]> {
  if (result.outcome !== "continue" && result.outcome !== "completed") {
    return [];
  }
  const [reply] = result.messages;
  if (reply?.role !== "assistant" || hasToolCall(reply)) {
    return [];
  }
  const after = await afterReply([...messages, reply], signal);
  signal.throwIfAborted();
  return after;
}

// As main skips its update after a batch that the deadline aborted
// (`chat/agent/index.ts:1131`), a batch past the deadline gets no hook. The
// results must commit, so the step does not wait for the hook past it.
async function afterBatch(
  result: StepResult,
  input: ToolBatchInput,
): Promise<UserMessage[]> {
  if (
    input.signal.aborted ||
    (result.outcome !== "continue" &&
      result.outcome !== "completed" &&
      result.outcome !== "waiting")
  ) {
    return [];
  }
  const after = await beforeDeadline(
    input.afterReply([...input.history, ...result.messages], input.signal),
    input.signal,
    input.log,
  );
  return after ?? [];
}

// A batch that ends the Turn with no reply runs one more step when the
// host's `onSilentEnd` asks for it. A batch past the deadline gets no hook.
async function continueSilentBatch(
  result: StepResult,
  input: ToolBatchInput,
): Promise<{ result: StepResult; facts: StepFact[] }> {
  if (result.outcome !== "completed" || input.signal.aborted) {
    return { result, facts: [] };
  }
  const fact = await silentEndFact(
    [...input.history, ...result.messages],
    input,
  );
  return fact && !input.signal.aborted
    ? { result: { ...result, outcome: "continue" }, facts: [fact] }
    : { result, facts: [] };
}

// The first of the host's continuations after a silent end whose key no
// continuation in the Turn answered yet, as main allows each once per run
// (index.ts:1586).
async function silentEndFact(
  messages: Message[],
  { onSilentEnd, facts, signal }: ModelInput,
): Promise<StepFact | undefined> {
  const next = (await onSilentEnd(messages, signal)).find(
    ({ answers }) =>
      !facts.some(
        (fact) => fact.kind === "continuation" && fact.answers === answers,
      ),
  );
  return next && { kind: "continuation", ...next };
}

function hasToolCall(message: AssistantMessage): boolean {
  return message.content.some((block) => block.type === "toolCall");
}

type ModelInput = Pick<
  StepInput<unknown>,
  | "client"
  | "session"
  | "tools"
  | "signal"
  | "onTextStop"
  | "onSilentEnd"
  | "facts"
>;

async function requestModel(
  { systemPrompt, messages, model }: StepRequest<unknown>,
  input: ModelInput,
): Promise<ModelOutcome> {
  const { client, session, tools, signal } = input;
  const { message: reply, failure } = await client.complete(
    {
      model,
      session,
      context: {
        systemPrompt,
        messages,
        tools: tools.map(toToolDeclaration),
      },
    },
    signal,
  );
  if (signal.aborted) {
    throw signal.reason;
  }
  if (failure) {
    return settled({ outcome: "failed", reply, failure });
  }
  if (hasToolCall(reply)) {
    return settled({ outcome: "continue", messages: [reply] });
  }
  if (reply.stopReason === "stop") {
    // A legacy no-reply marker is text, so it still ends the Turn quietly.
    if (assistantVisibleText(reply)) {
      const next = input.onTextStop
        ? await input.onTextStop(reply, signal)
        : "complete";
      signal.throwIfAborted();
      return settled({
        outcome: next === "continue" ? "continue" : "completed",
        messages: [reply],
      });
    }
    // A reply with no text, such as one with only thinking, answers nobody.
    const failure: ModelFailure = {
      kind: "empty_output",
      retryable: false,
      message: "The model returned an empty response.",
    };
    // A continuation drops the reply and commits the step with no messages,
    // so the next step sends the same request again.
    const fact = await silentEndFact([...messages, reply], input);
    signal.throwIfAborted();
    return fact
      ? {
          result: { outcome: "continue", messages: [] },
          facts: [fact],
          dropped: [reply],
        }
      : settled({ outcome: "failed", reply, failure });
  }
  // Text that the output limit cut off is not a reply, so nobody gets half an
  // answer. The same request would hit the limit again.
  if (reply.stopReason === "length") {
    return settled({
      outcome: "failed",
      reply,
      failure: {
        kind: "cut_off_output",
        retryable: false,
        message: "The reply hit the output token limit",
      },
    });
  }
  return settled({
    outcome: "failed",
    reply,
    failure: {
      kind: "invalid_response",
      retryable: false,
      message: `Unsupported stop reason: ${reply.stopReason}`,
    },
  });
}

function settled(result: StepResult): ModelOutcome {
  return { result, facts: [], dropped: [] };
}

type PendingToolCalls = {
  calls: ToolCall[];
  /**
   * The reply hit the output token limit, so any call in it may have cut-off
   * arguments that still parse.
   */
  truncated: boolean;
};

/**
 * The tool calls of the last reply that have no result yet. Only tool results
 * may follow the reply. Any other message means the reply has no open calls.
 */
function collectPendingToolCalls(messages: Message[]): PendingToolCalls {
  const answered = new Set<string>();
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (message?.role === "toolResult") {
      answered.add(message.toolCallId);
      continue;
    }
    if (message?.role !== "assistant") {
      return { calls: [], truncated: false };
    }
    return {
      calls: message.content.filter(
        (block): block is ToolCall =>
          block.type === "toolCall" && !answered.has(block.id),
      ),
      truncated: message.stopReason === "length",
    };
  }
  return { calls: [], truncated: false };
}

async function runToolCalls(
  pending: PendingToolCalls,
  input: ToolBatchInput,
): Promise<StepResult> {
  const hooks = input.hooks ?? {};
  const checks = pending.calls.map((call) =>
    checkToolCall(call, pending.truncated, input),
  );
  // As Pi runs a tool batch: one call of a sequential tool makes every call
  // of the message run one at a time.
  const sequentialToolNames = [
    ...new Set(
      pending.calls
        .map((call) => call.name)
        .filter(
          (name) =>
            input.tools.find((tool) => tool.name === name)?.sequential === true,
        ),
    ),
  ];
  const sequential = sequentialToolNames.length > 0;
  input.reportStep?.({
    kind: "tool_batch",
    callCount: pending.calls.length,
    sequentialToolNames,
  });
  const ready = checks.flatMap((check) => ("run" in check ? [] : [check.call]));
  const batchResults =
    hooks.beforeBatch && ready.length > 0
      ? await beforeDeadline(
          hooks.beforeBatch(ready, input.signal),
          input.signal,
          input.log,
        )
      : new Map<string, ToolResult>();
  if (!batchResults) {
    return finishToolCalls(checks.map(notStarted), hooks, input, sequential);
  }
  return finishToolCalls(
    checks.map((check) => {
      const result = batchResults.get(check.call.id);
      return result && !("run" in check) ? replaced(check, result) : check;
    }),
    hooks,
    input,
    sequential,
  );
}

// Runs each call after the one before it has ended. A lost lease stops the
// rest. After a result that waits or fails the Turn, or once the deadline
// passed, the rest do not run, as Pi stops a batch that its run aborted.
async function runInOrder(
  checks: CheckedToolCall[],
  hooks: ToolExecutionHooks,
  input: ToolBatchInput,
): Promise<ToolCallOutcome[]> {
  const outcomes: ToolCallOutcome[] = [];
  let skip: ToolCallStatus | undefined;
  for (const check of checks) {
    throwIfLeaseLost(input.signal);
    const next = skip ? noResult(check, skip) : check;
    // oxlint-disable-next-line no-await-in-loop -- Each call starts after the one before it ended.
    const outcome = await runToolCall(next, hooks, input);
    outcomes.push(outcome);
    skip ??= outcome.result.failsTurn
      ? "skipped_after_failure"
      : outcome.result.waits
        ? "skipped_after_wait"
        : input.signal.reason instanceof StepDeadlineError
          ? "skipped_after_deadline"
          : undefined;
  }
  return outcomes;
}

// Pi's text for a call that has no result, which main's model gets for a
// call after the one that aborted its run.
function noResult(
  { call }: CheckedToolCall,
  status: ToolCallStatus,
): CheckedToolCall {
  return { call, run: errorRun(status, "No result provided") };
}

/** Runs the calls that passed the before hooks, and gives the step's result. */
async function finishToolCalls(
  checked: CheckedToolCall[],
  hooks: ToolExecutionHooks,
  input: ToolBatchInput,
  sequential: boolean,
): Promise<StepResult> {
  // A Turn stopped during a before hook must start no tool.
  throwIfLeaseLost(input.signal);
  const batch = batchStart(checked.length);
  const results = sequential
    ? await runInOrder(checked, hooks, input)
    : await Promise.all(
        // oxlint-disable-next-line junior/bounded-fan-out -- The calls of one model message run together, as Pi runs a tool batch.
        checked.map((check) => runToolCall(check, hooks, input, batch)),
      );
  // A tool that the lost lease aborted returns an error result. Those results
  // must not reach the history, so the step throws as it does for an aborted
  // model request.
  throwIfLeaseLost(input.signal);
  const messages = results.map(({ result, call }) =>
    toResultMessage(call, result),
  );
  const failsTurn = results.find(({ result }) => result.failsTurn)?.result
    .failsTurn;
  if (failsTurn) {
    return { outcome: "failed_after_batch", messages, ...failsTurn };
  }
  const waits = results.flatMap(({ result }) =>
    result.waits ? [result.waits] : [],
  );
  if (waits.length > 0) {
    const ends = waits.flatMap((wait) =>
      wait.untilMs === undefined ? [] : [wait.untilMs],
    );
    return {
      outcome: "waiting",
      messages,
      wait: {
        reasons: [...new Set(waits.map((wait) => wait.reason))],
        ...(ends.length > 0 ? { untilMs: Math.min(...ends) } : undefined),
      },
    };
  }
  return {
    outcome: results.every(({ result }) => result.endsTurn === true)
      ? "completed"
      : "continue",
    messages,
  };
}

const DEADLINE = Symbol("deadline");

/** Resolves when `signal` aborts for the step's deadline, and never before. */
function untilDeadline(signal: AbortSignal): Promise<typeof DEADLINE> {
  return new Promise((resolve) => {
    const onAbort = () => {
      if (signal.reason instanceof StepDeadlineError) {
        resolve(DEADLINE);
      }
    };
    if (signal.aborted) {
      onAbort();
    } else {
      signal.addEventListener("abort", onAbort, { once: true });
    }
  });
}

function throwIfLeaseLost(signal: AbortSignal): void {
  if (signal.aborted && !(signal.reason instanceof StepDeadlineError)) {
    throw signal.reason;
  }
}

/**
 * The value of a before hook, or undefined when the deadline comes first. A
 * lost lease throws, so a stopped Turn reaches no later hook or tool.
 */
async function beforeDeadline<T>(
  work: Promise<T>,
  signal: AbortSignal,
  log: EngineLogger,
): Promise<T | undefined> {
  let abandoned = false;
  // A hook that fails after the deadline has no step left to fail.
  work.catch((error: unknown) => {
    if (abandoned) {
      log.exception(error, "turn.step.error_after_abort");
    }
  });
  let value: T | typeof DEADLINE;
  try {
    value = await Promise.race([work, untilDeadline(signal)]);
  } catch (error) {
    // A hook that rejects on the deadline's abort stops like one that hangs.
    if (!(signal.reason instanceof StepDeadlineError)) {
      throw error;
    }
    value = DEADLINE;
  }
  throwIfLeaseLost(signal);
  if (value === DEADLINE) {
    abandoned = true;
    return undefined;
  }
  return value;
}

/** A call that the deadline stopped before it ran. */
function notStarted(check: CheckedToolCall): CheckedToolCall {
  return "run" in check
    ? check
    : { call: check.call, run: notStartedRun(check.call) };
}

function notStartedRun(call: ToolCall): ToolCallRun {
  return errorRun(
    "not_started",
    `Tool call "${call.name}" did not start before the invocation limit. Call it again in a later step.`,
  );
}

/**
 * How a call ended. `skipped_after_wait`, `skipped_after_failure` and
 * `skipped_after_deadline`: an earlier call of its sequential batch gave a
 * result that waits or fails the Turn, or the deadline passed during it, so
 * it did not run.
 */
type ToolCallStatus =
  | "completed"
  | "failed"
  | "aborted"
  | "not_found"
  | "invalid_arguments"
  | "replay_skipped"
  | "truncated"
  | "dangling_skipped"
  | "replaced"
  | "timed_out"
  | "not_started"
  | "skipped_after_wait"
  | "skipped_after_failure"
  | "skipped_after_deadline";

/** `thrown` is what the tool threw, when its result stands for a throw. */
type ToolCallRun = {
  status: ToolCallStatus;
  result: ToolResult;
  thrown?: unknown;
};

type ToolCallOutcome = { call: ToolCall; result: ToolResult };

/** A call that is ready to run, or the result that it gets without running. */
type CheckedToolCall = ReadyToolCall | { call: ToolCall; run: ToolCallRun };

/** A call that passed core's checks. `call.arguments` are the validated ones. */
type ReadyToolCall = { call: ToolCall; tool: ToolDefinition; args: JsonObject };

/** A call that a before hook stopped: it does not run, and gets `result`. */
function replaced(
  { call }: ReadyToolCall,
  result: ToolResult,
): CheckedToolCall {
  return { call, run: { status: "replaced", result } };
}

// The start of a parallel batch's calls: they start together once every
// call's before hook ended, as Pi starts a batch's calls after it prepared
// all of them. Two calls that connect the same MCP provider then share one
// connect, as on main.
type BatchStart = { hookEnded: () => void; started: Promise<void> };

function batchStart(count: number): BatchStart {
  let left = count;
  let open: () => void = () => {};
  const started = new Promise<void>((resolve) => {
    open = resolve;
  });
  if (left <= 0) open();
  return {
    hookEnded: () => {
      left -= 1;
      if (left <= 0) open();
    },
    started,
  };
}

const UNBATCHED: BatchStart = {
  hookEnded: () => {},
  started: Promise.resolve(),
};

function runToolCall(
  check: CheckedToolCall,
  { beforeCall, afterCall }: ToolExecutionHooks,
  input: ToolBatchInput,
  batch: BatchStart = UNBATCHED,
): Promise<ToolCallOutcome> {
  const { call } = check;
  return input.tracer.withSpan(
    "gen_ai.execute_tool",
    {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": call.name,
      "gen_ai.tool.call.id": call.id,
      "gen_ai.tool.description": input.tools.find(
        (tool) => tool.name === call.name,
      )?.description,
      "gen_ai.tool.type": "function",
    },
    async (span) => {
      const run =
        "run" in check
          ? (batch.hookEnded(), check.run)
          : await startToolCall(check, beforeCall, span, input, batch);
      const { status, result } = run;
      span.setAttribute("app.tool_call.outcome", status);
      if ("thrown" in run) {
        span.fail("internal_error");
        // Inside the call's span, so the host can add to it.
        input.captureFailure?.({
          kind: "tool_failed",
          error: run.thrown,
          toolName: call.name,
          callId: call.id,
        });
      }
      if (!afterCall) {
        return { call, result };
      }
      const end = await afterCall({
        call,
        result,
        signal: input.signal,
        returned:
          !("thrown" in run) && (status === "completed" || status === "failed"),
        timedOut: status === "timed_out",
        rejected: status === "not_found" || status === "invalid_arguments",
      });
      if (end.spanAttributes) {
        span.setAttributes(end.spanAttributes);
      }
      return { call, result: end.result };
    },
    { spanName: `execute_tool ${call.name}` },
  );
}

// Runs `beforeCall` and then the call, unless the hook gives its result or
// the deadline comes first.
async function startToolCall(
  check: ReadyToolCall,
  beforeCall: ToolExecutionHooks["beforeCall"],
  span: Span,
  input: ToolBatchInput,
  batch: BatchStart,
): Promise<ToolCallRun> {
  let run: ToolCallRun | undefined;
  try {
    run = await beforeCallRun(check, beforeCall, span, input);
  } finally {
    batch.hookEnded();
  }
  await batch.started;
  return run ?? (await executeBeforeDeadline(check, input));
}

// The call's run when `beforeCall` ends it, or undefined when it must run.
async function beforeCallRun(
  check: ReadyToolCall,
  beforeCall: ToolExecutionHooks["beforeCall"],
  span: Span,
  input: ToolBatchInput,
): Promise<ToolCallRun | undefined> {
  if (input.signal.aborted) {
    return notStartedRun(check.call);
  }
  if (beforeCall) {
    const before = await beforeDeadline(
      beforeCall(check.call, input.signal).then((value) => ({ value })),
      input.signal,
      input.log,
    );
    if (!before) {
      return notStartedRun(check.call);
    }
    if (before.value?.spanAttributes) {
      span.setAttributes(before.value.spanAttributes);
    }
    if (before.value?.result) {
      return { status: "replaced", result: before.value.result };
    }
  }
  return undefined;
}

/** Finds the call's tool and checks its arguments, without running it. */
function checkToolCall(
  call: ToolCall,
  truncated: boolean,
  input: ToolBatchInput,
): CheckedToolCall {
  const skip = (run: ToolCallRun): CheckedToolCall => ({ call, run });
  if (input.skipDanglingToolCalls) {
    return skip(danglingRun(call, input));
  }
  if (truncated) {
    return skip(
      errorRun(
        "truncated",
        `Tool call "${call.name}" was not executed: the response hit the output token limit, so its arguments may be truncated. Re-issue the tool call with complete arguments.`,
      ),
    );
  }
  const tool = input.tools.find((candidate) => candidate.name === call.name);
  if (!tool) {
    return skip(errorRun("not_found", `Tool ${call.name} not found`));
  }
  if (input.replay && tool.replay === "never") {
    return skip(
      errorRun(
        "replay_skipped",
        "This call was interrupted before its result was saved, so it may have run. Check its effect before you call it again.",
      ),
    );
  }
  let args: unknown;
  try {
    const prepared = tool.prepareArguments
      ? tool.prepareArguments(call.arguments)
      : call.arguments;
    args = isJsonObject(prepared)
      ? validateToolArguments(tool, { ...call, arguments: prepared })
      : prepared;
  } catch (error) {
    return skip(errorRun("invalid_arguments", errorText(error)));
  }
  if (!isJsonObject(args)) {
    return skip(
      errorRun("invalid_arguments", "Tool arguments must be a JSON object"),
    );
  }
  return { call: { ...call, arguments: args }, tool, args };
}

/**
 * Runs a call, or gives a `timed_out` result with no text when the step
 * reaches its deadline first; the host's `afterCall` words it. The step does
 * not wait for a tool that ignores the abort.
 */
async function executeBeforeDeadline(
  check: ReadyToolCall,
  input: ToolBatchInput,
): Promise<ToolCallRun> {
  if (input.signal.aborted) {
    return notStartedRun(check.call);
  }
  const run = await Promise.race([
    executeToolCall(check, input),
    untilDeadline(input.signal),
  ]);
  return run === DEADLINE
    ? { status: "timed_out", result: { content: [], isError: true } }
    : run;
}

async function executeToolCall(
  { call, tool, args }: ReadyToolCall,
  input: ToolBatchInput,
): Promise<ToolCallRun> {
  // A throw from the tool is a result the model can react to.
  try {
    const result = await tool.execute(args, {
      callId: call.id,
      signal: input.signal,
      deadlineAtMs: input.deadlineAtMs,
    });
    return { status: result.isError ? "failed" : "completed", result };
  } catch (error) {
    if (input.signal.aborted) {
      return errorRun("aborted", errorText(error));
    }
    return { ...errorRun("failed", errorText(error)), thrown: error };
  }
}

function danglingRun(call: ToolCall, input: ToolBatchInput): ToolCallRun {
  const tool = input.tools.find((candidate) => candidate.name === call.name);
  return errorRun(
    "dangling_skipped",
    tool?.replay === "safe"
      ? "The previous Turn ended before this call returned, so there is no result. Call it again if you still need it."
      : "The previous Turn ended before this call's result was saved. It may or may not have run. Check its effect before you call it again.",
  );
}

// `validateToolArguments` returns `any`.
function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function errorRun(status: ToolCallStatus, text: string): ToolCallRun {
  return {
    status,
    result: { content: [{ type: "text", text }], isError: true },
  };
}

function toResultMessage(
  call: ToolCall,
  result: ToolResult,
): ToolResultMessage {
  const message: ToolResultMessage = {
    role: "toolResult",
    toolCallId: call.id,
    toolName: call.name,
    content: result.content,
    isError: result.isError === true,
    timestamp: Date.now(),
  };
  if (result.details !== undefined) {
    message.details = result.details;
  }
  return message;
}
