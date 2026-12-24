import type {
  CodeModeErrorKind,
  CodeModeCall,
  CodeModeResult,
} from "@/chat/tool-runtime/codemode-result";
import { randomInt } from "node:crypto";
import {
  CodemodeSandbox,
  type CodemodeHostCall,
  type CodemodeOutcome,
  type CodemodeResult,
  type CodemodeRun,
} from "@earendil-works/pi-codemode";
import {
  MAX_TOOL_ACTION_BATCH,
  type ToolAction,
  type ToolActionReviewResult,
} from "@/chat/guardian/gate";
import type { ScriptCallStatus } from "@/chat/guardian/proposal";
import * as Sentry from "@/chat/sentry";
import { TURN_LIMIT_WRAP_UP_MESSAGE } from "@/chat/tool-runtime/turn-limit";
import { retiredToolText } from "@/chat/tool-runtime/catalog-tool-call";
import type { AnyToolDefinition } from "@/chat/tool-support/definition";
import type {
  ScriptToolCallOutcome,
  ScriptToolPipeline,
} from "@/chat/tool-runtime/script-tool-call";
import {
  codeModeSpanAttributes,
  type CodeModeTelemetry,
} from "@/chat/codemode/telemetry";
import { redirectDeclarations, scriptRedirect } from "@/chat/codemode/redirect";
import {
  renderToolNameHint,
  suggestionCount,
  findToolNameHint,
} from "@/chat/tool-support/tool-name-suggestions";

export const CODE_MODE_SCRIPT_TIMEOUT_MS = 120_000;

const MAX_CALL_ERROR_CHARS = 2_000;

const CALL_SETTLE_GRACE_MS = 3_000;
const TRUNCATED = "\n[truncated]";

interface ScriptCall extends CodeModeCall {
  input: unknown;
  started: boolean;
}

export interface CodeModeScriptRun {
  toolCallId: string;
  source: string;
  tools: Record<string, AnyToolDefinition>;
  modelOnlyTools: readonly string[];
  pipeline: ScriptToolPipeline;
  countToolCall(): number;
  maxToolCallsPerTurn: number;
  signal?: AbortSignal | undefined;
}

export interface CodeModeToolOptions {
  scriptTools: Record<string, AnyToolDefinition>;
  modelOnlyTools: CodeModeScriptRun["modelOnlyTools"];
  pipeline: CodeModeScriptRun["pipeline"];
  countToolCall(): number;
  maxToolCallsPerTurn: number;
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

async function settleCalls(pending: Set<Promise<void>>): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const grace = new Promise<void>((done) => {
    timer = setTimeout(done, CALL_SETTLE_GRACE_MS);
  });
  const settled = (async () => {
    /* oxlint-disable no-await-in-loop -- New calls can start while earlier ones settle. */
    while (pending.size > 0) {
      await Promise.allSettled(pending);
    }
    /* oxlint-enable no-await-in-loop */
  })();
  try {
    await Promise.race([settled, grace]);
  } finally {
    clearTimeout(timer);
  }
}

function cut(text: string, maxChars: number): string {
  return text.length <= maxChars
    ? text
    : `${text.slice(0, Math.max(0, maxChars - TRUNCATED.length))}${TRUNCATED}`;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function scriptValue(
  result: Extract<ScriptToolCallOutcome, { status: "ok" }>["result"],
): unknown {
  const { content, details } = result;
  const contentOnly =
    details !== null &&
    typeof details === "object" &&
    !Array.isArray(details) &&
    Object.keys(details).length === 0;
  if (!contentOnly) {
    return details;
  }
  return content
    .flatMap((part) => (part.type === "text" ? [part.text] : []))
    .join("\n");
}

function provenanceStatus(call: ScriptCall): ScriptCallStatus | undefined {
  switch (call.status) {
    case "ok":
      return "completed";
    case "rejected":
      return "rejected";
    case "error":
    case "interrupted":
      return "failed";
    default:
      return undefined;
  }
}

const MISSING_TOOL_MESSAGE = /^tools\.(\S+) does not exist\./;

function vmErrorKind(result: CodemodeResult): CodeModeErrorKind | undefined {
  if (result.ok) {
    return undefined;
  }
  const { error } = result;
  if (error.kind !== "script") {
    return error.kind;
  }
  if (
    error.name === "InternalError" &&
    error.message.includes("out of memory")
  ) {
    return "memory";
  }
  if (error.name === "TypeError" && MISSING_TOOL_MESSAGE.test(error.message)) {
    return "missing_tool";
  }
  return "script";
}

function missingToolHint(
  message: string,
  tools: Record<string, AnyToolDefinition>,
): { hint: string; suggestionCount: number } {
  const missing = MISSING_TOOL_MESSAGE.exec(message)![1]!;
  const retired = retiredToolText(missing);
  if (retired) return { hint: `\n${retired}`, suggestionCount: 1 };
  const hint = findToolNameHint(missing, tools);
  const text = renderToolNameHint(hint, "tools.");
  return {
    hint: text && !message.includes("Did you mean") ? `\n${text}` : "",
    suggestionCount: suggestionCount(hint),
  };
}

function scriptOutput(result: CodemodeResult): string {
  return result.output
    .map((item) =>
      item.type === "text" ? item.text : `[image ${item.mimeType} not shown]`,
    )
    .join("\n");
}

export async function runCodeModeScript(
  run: CodeModeScriptRun,
): Promise<CodeModeResult> {
  const parentSpan = Sentry.getActiveSpan();
  const inParentSpan = <T>(work: () => Promise<T>): Promise<T> =>
    parentSpan ? Sentry.withActiveSpan(parentSpan, work) : work();

  const controller = new AbortController();
  const onAbort = () => controller.abort(run.signal?.reason);
  if (run.signal?.aborted) {
    onAbort();
  } else {
    run.signal?.addEventListener("abort", onAbort, { once: true });
  }

  const calls: ScriptCall[] = [];
  const pending = new Set<Promise<void>>();
  const telemetry: CodeModeTelemetry = {
    scriptBytes: Buffer.byteLength(run.source),
    callCount: 0,
    peakConcurrentCalls: 0,
    rejectedCallCount: 0,
    batchLimitRejectedCallCount: 0,
    redirectedCallCount: 0,
    outputBytes: 0,
  };
  let drain: CodemodeHostCall[] = [];
  let lastSeq = 0;
  let runningCalls = 0;
  let pauseError: unknown;

  const modelOnly = new Set(run.modelOnlyTools);
  const redirectOf = (host: CodemodeHostCall) => {
    const redirect =
      host.target === "tool" &&
      modelOnly.has(host.name) &&
      !Object.hasOwn(run.tools, host.name)
        ? scriptRedirect(host.name, host.args, run.tools)
        : undefined;
    if (redirect) {
      telemetry.redirectedCallCount += 1;
    }
    return redirect;
  };

  const track = (work: Promise<void>) => {
    pending.add(work);
    void work.finally(() => pending.delete(work));
  };

  let vm: CodemodeRun | undefined;
  const answer = (
    hostCallId: number,
    outcome: CodemodeOutcome,
  ): string | undefined => {
    if (!vm || vm.finished) {
      return undefined;
    }
    const seq = ++lastSeq;
    try {
      vm.deliver(seq, Date.now(), hostCallId, outcome);
      return undefined;
    } catch (error) {
      const message = `The tool result cannot be sent to the script: ${errorMessage(error)}`;
      vm.deliver(seq, Date.now(), hostCallId, { ok: false, message });
      return message;
    }
  };

  const fail = (
    call: ScriptCall,
    hostCallId: number,
    status: "error" | "rejected",
    message: string,
  ) => {
    call.status = status;
    call.error = cut(message, MAX_CALL_ERROR_CHARS);
    answer(hostCallId, { ok: false, message });
  };

  const runCall = async (
    host: CodemodeHostCall,
    call: ScriptCall,
    tool: AnyToolDefinition,
    review: (action: ToolAction) => Promise<ToolActionReviewResult>,
  ) => {
    let outcome: ScriptToolCallOutcome;
    try {
      outcome = await inParentSpan(() =>
        run.pipeline.callFromScript({
          toolCallId: call.id,
          toolName: call.toolName,
          tool,
          input: host.args,
          signal: controller.signal,
          review: async (action) => {
            const result = await review(action);
            if (!result.allowed) {
              return result;
            }
            controller.signal.throwIfAborted();
            call.started = true;
            runningCalls += 1;
            telemetry.peakConcurrentCalls = Math.max(
              telemetry.peakConcurrentCalls,
              runningCalls,
            );
            return result;
          },
        }),
      );
    } catch (error) {
      pauseError ??= error;
      controller.abort(error);
      call.status = call.started ? "interrupted" : "not_started";
      return;
    } finally {
      if (call.started) {
        runningCalls -= 1;
      }
    }
    switch (outcome.status) {
      case "ok": {
        const undeliverable = answer(host.id, {
          ok: true,
          value: scriptValue(outcome.result),
        });
        call.status = undeliverable ? "error" : "ok";
        if (undeliverable) {
          call.error = cut(undeliverable, MAX_CALL_ERROR_CHARS);
        }
        if (outcome.nudges.length > 0) {
          call.nudges = outcome.nudges;
        }
        return;
      }
      case "rejected":
        telemetry.rejectedCallCount += 1;
        call.guardianActionRejection = outcome.marker;
        fail(call, host.id, "rejected", outcome.error.message);
        return;
      case "error":
        fail(call, host.id, "error", outcome.error.message);
        return;
      case "preempted":
        call.status = call.started ? "interrupted" : "not_started";
        return;
    }
  };

  const flush = async () => {
    const hostCalls = drain;
    drain = [];
    const accepted: Array<{
      call: ScriptCall;
      host: CodemodeHostCall;
      tool: AnyToolDefinition;
    }> = [];
    for (const host of hostCalls) {
      const call: ScriptCall = {
        id: `${run.toolCallId}/c${host.id}`,
        input: host.args,
        started: false,
        status: "not_started",
        toolName: host.name,
      };
      calls.push(call);
      const tool =
        host.target === "tool" && Object.hasOwn(run.tools, host.name)
          ? run.tools[host.name]
          : undefined;
      if (!tool) {
        fail(
          call,
          host.id,
          "error",
          redirectOf(host) ?? `${host.name} is not a script tool.`,
        );
        continue;
      }
      if (run.countToolCall() > run.maxToolCallsPerTurn) {
        fail(call, host.id, "error", TURN_LIMIT_WRAP_UP_MESSAGE);
        continue;
      }
      accepted.push({ call, host, tool });
    }
    if (accepted.length === 0) {
      return;
    }

    const rawActions = accepted.map(({ call, tool }): ToolAction => ({
      toolCallId: call.id,
      toolName: call.toolName,
      tool,
      input: (call.input ?? {}) as Record<string, unknown>,
    }));
    if (accepted.length > MAX_TOOL_ACTION_BATCH) {
      const results = await run.pipeline.reviewScriptCalls(
        rawActions,
        controller.signal,
      );
      telemetry.batchLimitRejectedCallCount += accepted.length;
      for (const { call, host } of accepted) {
        const result = results.get(call.id);
        fail(
          call,
          host.id,
          "error",
          result && !result.allowed
            ? result.error.message
            : `Too many tool calls at once (${accepted.length}).`,
        );
      }
      return;
    }

    const submissions = accepted.map(() => deferred<ToolAction | undefined>());
    const reviews = (async () => {
      const actions = (
        await Promise.all(submissions.map((entry) => entry.promise))
      ).filter((action): action is ToolAction => action !== undefined);
      if (actions.length === 0) {
        return new Map<string, ToolActionReviewResult>();
      }
      const earlier = calls.flatMap((call) => {
        const status = provenanceStatus(call);
        return status
          ? [{ input: call.input, status, toolName: call.toolName }]
          : [];
      });
      return await run.pipeline.reviewScriptCalls(
        actions.map((action) => ({
          ...action,
          attemptId: run.toolCallId,
          script: { source: run.source, calls: earlier },
        })),
        controller.signal,
      );
    })();
    void reviews.catch(() => undefined);

    for (const [index, { call, host, tool }] of accepted.entries()) {
      const submission = submissions[index]!;
      track(
        runCall(host, call, tool, async (action) => {
          submission.resolve(action);
          return (await reviews).get(action.toolCallId)!;
        }).finally(() => submission.resolve(undefined)),
      );
    }
  };

  const sandbox = new CodemodeSandbox();
  const startedAt = performance.now();
  let readyAt: number | undefined;
  try {
    vm = sandbox.start(run.source, {
      startedAt: Date.now(),
      seed: randomInt(0, 2 ** 32),
      tools: [
        ...Object.entries(run.tools).map(([name, tool]) => ({
          name,
          description: tool.description,
        })),
        ...redirectDeclarations(run.modelOnlyTools, run.tools),
      ],
      signal: controller.signal,
      timeoutMs: CODE_MODE_SCRIPT_TIMEOUT_MS,
      onStarted: () => {
        readyAt = performance.now();
      },
      onCall: (call) => {
        telemetry.callCount += 1;
        drain.push(call);
      },
      onIdle: () => {
        if (drain.length > 0) {
          track(flush());
        }
      },
    });
    let vmResult: CodemodeResult;
    try {
      vmResult = await vm.result;
    } finally {
      controller.abort();
    }
    const settledAt = performance.now();
    await settleCalls(pending);
    for (const call of calls) {
      if (call.status === "not_started" && call.started) {
        call.status = "interrupted";
      }
    }
    for (const host of drain) {
      const error = redirectOf(host);
      calls.push({
        id: `${run.toolCallId}/c${host.id}`,
        input: host.args,
        started: false,
        status: "not_started",
        toolName: host.name,
        ...(error ? { error } : undefined),
      });
    }
    if (pauseError !== undefined) {
      throw pauseError;
    }

    const output = scriptOutput(vmResult);
    const valueJson =
      vmResult.ok && vmResult.value !== undefined
        ? (JSON.stringify(vmResult.value) ?? "")
        : "";
    const errorKind = vmErrorKind(vmResult);
    const missingTool =
      !vmResult.ok && errorKind === "missing_tool"
        ? missingToolHint(vmResult.error.message, run.tools)
        : undefined;
    Object.assign(telemetry, {
      outputBytes: Buffer.byteLength(output) + Buffer.byteLength(valueJson),
      ...(readyAt !== undefined
        ? {
            vmStartMs: Math.round(readyAt - startedAt),
            runMs: Math.round(settledAt - readyAt),
          }
        : undefined),
      ...(errorKind ? { errorKind } : undefined),
      ...(missingTool
        ? { missingToolSuggestionCount: missingTool.suggestionCount }
        : undefined),
    });
    return {
      ok: vmResult.ok,
      ...(vmResult.ok
        ? { value: vmResult.value }
        : {
            error: {
              kind: errorKind!,
              message: `${vmResult.error.stack ?? vmResult.error.message}${missingTool?.hint ?? ""}`,
            },
          }),
      output,
      calls: calls.map(({ input: _input, started: _started, ...call }) => call),
    };
  } finally {
    run.signal?.removeEventListener("abort", onAbort);
    parentSpan?.setAttributes(codeModeSpanAttributes(telemetry));
    await sandbox.close();
  }
}
