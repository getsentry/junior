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
import { assistantVisibleText, hasToolCall } from "@/core/turn/replies";
import type {
  StepTools,
  ToolExecutionHooks,
  ToolDefinition,
  ToolResult,
} from "@/core/tool";

export type StepRequest<T> = {
  systemPrompt: string;
  messages: Message[];
  model: ModelSettings;
  newMessages: T[];
};

export type StepInput<T, R extends StepRequest<T> = StepRequest<T>> = {
  history: Message[];
  request: () => Promise<R | { wait: TurnWait }>;
  tools: ToolDefinition[];
  hooks?: ToolExecutionHooks;
  acceptsEmptyStop?: StepTools["acceptsEmptyStop"];
  onTextStop?: StepTools["onTextStop"];
  onSilentEnd: StepTools["onSilentEnd"];
  afterReply: StepTools["afterReply"];
  facts: StepFact[];
  client: ModelClient;
  session: string;
  replay: boolean;
  skipDanglingToolCalls: boolean;
  signal: AbortSignal;
  deadlineAtMs: number;
  captureFailure?: CaptureFailure;
  reportStep?: ReportStep;
  log: EngineLogger;
  tracer: EngineTracer;
  save?: (newMessages: T[]) => Promise<void>;
  beforeModelCall?: (
    request: R,
    signal: AbortSignal,
  ) => Promise<{ replacement: HistoryReplacement } | undefined>;
};

type ToolBatchInput = Omit<
  StepInput<unknown>,
  "request" | "beforeModelCall" | "save"
>;

export type StepFacts =
  | { kind: "tool_batch"; callCount: number; sequentialToolNames: string[] }
  | { kind: "deadline_reached"; budgetMs: number; remainingMs: number }
  | ModelRetry;

export type ReportStep = (facts: StepFacts) => void;

export class StepDeadlineError extends Error {}

export type TurnWait = { reasons: string[]; untilMs?: number };

export type StepResult =
  | { outcome: "history_replaced"; replacement: HistoryReplacement }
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

export async function runStep<T, R extends StepRequest<T>>(
  input: StepInput<T, R>,
): Promise<{
  result: StepResult;
  newMessages: T[];
  afterReply: UserMessage[];
  facts: StepFact[];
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
  if (input.beforeModelCall) {
    const replaced = await input.beforeModelCall(request, input.signal);
    input.signal.throwIfAborted();
    if (replaced) {
      return {
        result: { outcome: "history_replaced", ...replaced },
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

type ModelInput = Pick<
  StepInput<unknown>,
  | "client"
  | "session"
  | "tools"
  | "signal"
  | "acceptsEmptyStop"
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
    if (input.acceptsEmptyStop || assistantVisibleText(reply)) {
      const next = input.onTextStop
        ? await input.onTextStop(reply, signal)
        : "complete";
      signal.throwIfAborted();
      return settled({
        outcome: next === "continue" ? "continue" : "completed",
        messages: [reply],
      });
    }
    const failure: ModelFailure = {
      kind: "empty_output",
      retryable: false,
      message: "The model returned an empty response.",
    };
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
  truncated: boolean;
};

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

function noResult(
  { call }: CheckedToolCall,
  status: ToolCallStatus,
): CheckedToolCall {
  return { call, run: errorRun(status, "No result provided") };
}

async function finishToolCalls(
  checked: CheckedToolCall[],
  hooks: ToolExecutionHooks,
  input: ToolBatchInput,
  sequential: boolean,
): Promise<StepResult> {
  throwIfLeaseLost(input.signal);
  const batch = batchStart(checked.length);
  const results = sequential
    ? await runInOrder(checked, hooks, input)
    : await Promise.all(
        // oxlint-disable-next-line junior/bounded-fan-out -- The calls of one model message run together, as Pi runs a tool batch.
        checked.map((check) => runToolCall(check, hooks, input, batch)),
      );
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

async function beforeDeadline<T>(
  work: Promise<T>,
  signal: AbortSignal,
  log: EngineLogger,
): Promise<T | undefined> {
  let abandoned = false;
  work.catch((error: unknown) => {
    if (abandoned) {
      log.exception(error, "turn.step.error_after_abort");
    }
  });
  let value: T | typeof DEADLINE;
  try {
    value = await Promise.race([work, untilDeadline(signal)]);
  } catch (error) {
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

type ToolCallRun = {
  status: ToolCallStatus;
  result: ToolResult;
  thrown?: unknown;
};

type ToolCallOutcome = { call: ToolCall; result: ToolResult };

type CheckedToolCall = ReadyToolCall | { call: ToolCall; run: ToolCallRun };

type ReadyToolCall = { call: ToolCall; tool: ToolDefinition; args: JsonObject };

function replaced(
  { call }: ReadyToolCall,
  result: ToolResult,
): CheckedToolCall {
  return { call, run: { status: "replaced", result } };
}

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
