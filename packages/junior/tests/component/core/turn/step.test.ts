import type { AssistantMessage, Context, Message } from "@earendil-works/pi-ai";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as Sentry from "@/chat/sentry";
import type { ModelSettings } from "@/core/model/client";
import type { ToolDefinition } from "@/core/tool";
import type { FailureReport } from "@/core/turn/failure";
import { runStep, StepDeadlineError, type StepInput } from "@/core/turn/step";
import {
  createAssistantMessage,
  fakeModelClient,
} from "../../../fixtures/model-stream";
import { engineLogger } from "@/turn-steps/engine-context";
import { engineTracer } from "@/turn-steps/tracer";

const user: Message = { role: "user", content: "hi", timestamp: 0 };

function tool(
  name: string,
  options: Pick<ToolDefinition, "replay" | "execute">,
): ToolDefinition {
  return {
    name,
    description: `The ${name} tool.`,
    parameters: { type: "object", properties: {} },
    ...options,
  };
}

const MODEL: ModelSettings = {
  id: "test-model",
  reasoning: "none",
  recordContent: false,
  refusalFallbackId: null,
};

/** A step whose model request is the history, with no new messages. */
function stepInput(
  overrides: Partial<StepInput<string>> & Pick<StepInput<string>, "history">,
): StepInput<string> {
  return {
    request: () =>
      Promise.resolve({
        systemPrompt: "You are Junior.",
        messages: overrides.history,
        model: MODEL,
        newMessages: [],
      }),
    log: engineLogger,
    tracer: engineTracer,
    tools: [],
    client: fakeModelClient([]),
    session: "conversation-1",
    replay: false,
    skipDanglingToolCalls: false,
    signal: new AbortController().signal,
    deadlineAtMs: Number.MAX_SAFE_INTEGER,
    afterReply: () => Promise.resolve([]),
    onSilentEnd: () => Promise.resolve([]),
    facts: [],
    ...overrides,
  };
}

function replyWithCalls(...names: string[]): AssistantMessage {
  return createAssistantMessage({
    type: "toolCalls",
    calls: names.map((name) => ({ name, arguments: {}, id: `call-${name}` })),
  });
}

describe("runStep", () => {
  it("completes the Turn with a text reply and sends only tool declarations", async () => {
    const requests: Context[] = [];
    const reply = createAssistantMessage({ type: "text", text: "hello" });
    const lookup = tool("lookup", {
      replay: "safe",
      execute: () => Promise.resolve({ content: [] }),
    });

    const { result } = await runStep(
      stepInput({
        history: [user],
        tools: [lookup],
        client: fakeModelClient([
          {
            type: "message",
            message: reply,
            onRequest: (context) => {
              requests.push(context);
            },
          },
        ]),
      }),
    );

    expect(result).toEqual({ outcome: "completed", messages: [reply] });
    expect(requests[0]?.tools).toEqual([
      {
        name: "lookup",
        description: "The lookup tool.",
        parameters: { type: "object", properties: {} },
      },
    ]);
  });

  it("runs a tool call in the next step and continues with its result", async () => {
    const reply = replyWithCalls("lookup");
    const lookup = tool("lookup", {
      replay: "safe",
      execute: () =>
        Promise.resolve({
          content: [{ type: "text", text: "found it" }],
          details: { hits: 1 },
        }),
    });

    const { result: modelStep } = await runStep(
      stepInput({
        history: [user],
        tools: [lookup],
        client: fakeModelClient([{ type: "message", message: reply }]),
      }),
    );
    const { result: toolStep } = await runStep(
      stepInput({ history: [user, reply], tools: [lookup] }),
    );

    expect(modelStep).toEqual({ outcome: "continue", messages: [reply] });
    expect(toolStep).toMatchObject({
      outcome: "continue",
      messages: [
        {
          role: "toolResult",
          toolCallId: "call-lookup",
          content: [{ type: "text", text: "found it" }],
          details: { hits: 1 },
          isError: false,
        },
      ],
    });
  });

  it("builds the model request only for a model step, and returns its new messages", async () => {
    const reply = replyWithCalls("lookup");
    const lookup = tool("lookup", {
      replay: "safe",
      execute: () => Promise.resolve({ content: [] }),
    });
    const note: Message = { role: "user", content: "a note", timestamp: 0 };
    const requests: Context[] = [];
    let built = 0;
    const request = () => {
      built += 1;
      return Promise.resolve({
        systemPrompt: "You are Junior.",
        messages: [user, note],
        model: MODEL,
        newMessages: ["note"],
      });
    };

    const modelStep = await runStep(
      stepInput({
        history: [user],
        request,
        client: fakeModelClient([
          {
            type: "message",
            message: reply,
            onRequest: (context) => {
              requests.push(context);
            },
          },
        ]),
      }),
    );
    const toolStep = await runStep(
      stepInput({ history: [user, reply], tools: [lookup], request }),
    );

    expect(built).toBe(1);
    expect(requests[0]?.messages).toEqual([user, note]);
    expect(modelStep.newMessages).toEqual(["note"]);
    expect(toolStep).toMatchObject({
      result: { outcome: "continue" },
      newMessages: [],
    });
  });

  it("gives the model an error result for a tool that throws, is unknown, or gets invalid arguments", async () => {
    const ran: string[] = [];
    const failure = new Error("upstream is down");
    const broken = tool("broken", {
      replay: "safe",
      execute: () => Promise.reject(failure),
    });
    const reports: FailureReport[] = [];
    const search: ToolDefinition = {
      ...tool("search", {
        replay: "safe",
        execute: () => {
          ran.push("search");
          return Promise.resolve({ content: [] });
        },
      }),
      parameters: {
        type: "object",
        properties: { query: { type: "string" } },
        required: ["query"],
      },
    };

    const { result } = await runStep(
      stepInput({
        history: [user, replyWithCalls("broken", "missing", "search")],
        tools: [broken, search],
        captureFailure: (report) => {
          reports.push(report);
          return undefined;
        },
      }),
    );

    expect(ran).toEqual([]);
    // Only the throw is reported. Core's own checks are not failures.
    expect(reports).toEqual([
      {
        kind: "tool_failed",
        error: failure,
        toolName: "broken",
        callId: "call-broken",
      },
    ]);
    expect(result).toMatchObject({
      outcome: "continue",
      messages: [
        {
          toolCallId: "call-broken",
          content: [{ type: "text", text: "upstream is down" }],
          isError: true,
        },
        {
          toolCallId: "call-missing",
          content: [{ type: "text", text: "Tool missing not found" }],
          isError: true,
        },
        { toolCallId: "call-search", isError: true },
      ],
    });
  });

  it("runs the calls of a message with no sequential tool at the same time", async () => {
    let running = 0;
    let mostRunning = 0;
    const execute = async () => {
      running += 1;
      mostRunning = Math.max(mostRunning, running);
      await Promise.resolve();
      running -= 1;
      return { content: [] };
    };

    await runStep(
      stepInput({
        history: [user, replyWithCalls("first", "second")],
        tools: [
          tool("first", { replay: "safe", execute }),
          tool("second", { replay: "safe", execute }),
        ],
      }),
    );

    expect(mostRunning).toBe(2);
  });

  it("ends the Turn only when every call in the batch ends it", async () => {
    const signIn = tool("sign_in", {
      replay: "safe",
      execute: () =>
        Promise.resolve({
          content: [{ type: "text", text: "Sign-in link sent." }],
          endsTurn: true,
        }),
    });
    const lookup = tool("lookup", {
      replay: "safe",
      execute: () => Promise.resolve({ content: [] }),
    });

    const { result: alone } = await runStep(
      stepInput({
        history: [user, replyWithCalls("sign_in")],
        tools: [signIn],
      }),
    );
    const { result: mixed } = await runStep(
      stepInput({
        history: [user, replyWithCalls("sign_in", "lookup")],
        tools: [signIn, lookup],
      }),
    );

    expect(alone.outcome).toBe("completed");
    expect(mixed.outcome).toBe("continue");
  });

  it("runs only safe calls again on replay, and only calls with no result", async () => {
    const ran: string[] = [];
    const record = (name: string) => () => {
      ran.push(name);
      return Promise.resolve({ content: [] });
    };
    const tools = [
      tool("read", { replay: "safe", execute: record("read") }),
      tool("send", { replay: "never", execute: record("send") }),
      tool("done", { replay: "never", execute: record("done") }),
    ];
    const saved: Message = {
      role: "toolResult",
      toolCallId: "call-done",
      toolName: "done",
      content: [],
      isError: false,
      timestamp: 0,
    };

    const { result } = await runStep(
      stepInput({
        history: [user, replyWithCalls("read", "send", "done"), saved],
        tools,
        replay: true,
      }),
    );

    expect(ran).toEqual(["read"]);
    expect(result).toMatchObject({
      outcome: "continue",
      messages: [
        { toolCallId: "call-read", isError: false },
        { toolCallId: "call-send", isError: true },
      ],
    });
  });

  it("does not run calls or keep text from a reply that hit the output token limit", async () => {
    const ran: string[] = [];
    const send = tool("send", {
      replay: "safe",
      execute: () => {
        ran.push("send");
        return Promise.resolve({ content: [] });
      },
    });
    const cutOffCalls = createAssistantMessage({
      type: "toolCalls",
      calls: [{ name: "send", arguments: {}, id: "call-send" }],
      stopReason: "length",
    });
    const cutOffText = createAssistantMessage({
      type: "text",
      text: "Here is the first half",
      stopReason: "length",
    });

    const { result: toolStep } = await runStep(
      stepInput({ history: [user, cutOffCalls], tools: [send] }),
    );
    const { result: modelStep } = await runStep(
      stepInput({
        history: [user],
        client: fakeModelClient([{ type: "message", message: cutOffText }]),
      }),
    );

    expect(ran).toEqual([]);
    expect(toolStep).toMatchObject({
      outcome: "continue",
      messages: [{ toolCallId: "call-send", isError: true }],
    });
    expect(modelStep).toEqual({
      outcome: "failed",
      reply: cutOffText,
      failure: {
        kind: "cut_off_output",
        retryable: false,
        message: "The reply hit the output token limit",
      },
    });
  });

  it("fails the step on a reply with only thinking, but completes on a legacy no-reply marker", async () => {
    const thinkingOnly: AssistantMessage = {
      ...createAssistantMessage({ type: "text", text: "" }),
      content: [{ type: "thinking", thinking: "Nothing to say." }],
    };
    const marker = createAssistantMessage({
      type: "text",
      text: "[[NO_REPLY]]",
    });

    const { result: thinkingStep } = await runStep(
      stepInput({
        history: [user],
        client: fakeModelClient([{ type: "message", message: thinkingOnly }]),
      }),
    );
    const { result: markerStep } = await runStep(
      stepInput({
        history: [user],
        client: fakeModelClient([{ type: "message", message: marker }]),
      }),
    );

    expect(thinkingStep).toEqual({
      outcome: "failed",
      reply: thinkingOnly,
      failure: {
        kind: "empty_output",
        retryable: false,
        message: "The model returned an empty response.",
      },
    });
    expect(markerStep).toEqual({ outcome: "completed", messages: [marker] });
  });

  it("continues an empty reply with the first continuation whose key no earlier one answered", async () => {
    const thinkingOnly: AssistantMessage = {
      ...createAssistantMessage({ type: "text", text: "" }),
      content: [{ type: "thinking", thinking: "Nothing to say." }],
    };
    const ask = { reason: "empty_output", answers: "ask:call-1" };
    const summary = { reason: "compaction_empty", answers: "summary:0" };
    const step = (facts: StepInput<string>["facts"]) =>
      runStep(
        stepInput({
          history: [user],
          client: fakeModelClient([{ type: "message", message: thinkingOnly }]),
          onSilentEnd: () => Promise.resolve([ask, summary]),
          facts,
        }),
      );

    const first = await step([]);
    const second = await step([{ kind: "continuation", ...ask }]);
    const third = await step([
      { kind: "continuation", ...ask },
      { kind: "continuation", ...summary },
    ]);

    expect(first).toMatchObject({
      result: { outcome: "continue", messages: [] },
      facts: [{ kind: "continuation", ...ask }],
    });
    expect(second).toMatchObject({
      result: { outcome: "continue", messages: [] },
      facts: [{ kind: "continuation", ...summary }],
    });
    expect(third.result).toMatchObject({ outcome: "failed" });
  });

  it("asks onTextStop after a text reply, which keeps the reply and continues or completes", async () => {
    const reply = createAssistantMessage({ type: "text", text: "Done." });
    const asked: AssistantMessage[] = [];
    const step = (next: "complete" | "continue") =>
      runStep(
        stepInput({
          history: [user],
          client: fakeModelClient([{ type: "message", message: reply }]),
          onTextStop: (stopped) => {
            asked.push(stopped);
            return Promise.resolve(next);
          },
        }),
      );

    const { result: continued } = await step("continue");
    const { result: completed } = await step("complete");

    expect(continued).toEqual({ outcome: "continue", messages: [reply] });
    expect(completed).toEqual({ outcome: "completed", messages: [reply] });
    expect(asked).toEqual([reply, reply]);
  });

  it("does not ask onTextStop about a reply with tool calls or with no text", async () => {
    const thinkingOnly: AssistantMessage = {
      ...createAssistantMessage({ type: "text", text: "" }),
      content: [{ type: "thinking", thinking: "Nothing to say." }],
    };
    let asked = 0;
    const onTextStop = () => {
      asked += 1;
      return Promise.resolve("continue" as const);
    };

    for (const message of [replyWithCalls("lookup"), thinkingOnly]) {
      await runStep(
        stepInput({
          history: [user],
          client: fakeModelClient([{ type: "message", message }]),
          onTextStop,
        }),
      );
    }

    expect(asked).toBe(0);
  });

  it("fails the step when onTextStop throws or the step aborts during it", async () => {
    const reply = createAssistantMessage({ type: "text", text: "Done." });
    const stopped = new Error("lease lost");
    const aborted = new AbortController();

    await expect(
      runStep(
        stepInput({
          history: [user],
          client: fakeModelClient([{ type: "message", message: reply }]),
          onTextStop: () => Promise.reject(new Error("host failed")),
        }),
      ),
    ).rejects.toThrow("host failed");
    await expect(
      runStep(
        stepInput({
          history: [user],
          client: fakeModelClient([{ type: "message", message: reply }]),
          signal: aborted.signal,
          onTextStop: () => {
            aborted.abort(stopped);
            return Promise.resolve("complete");
          },
        }),
      ),
    ).rejects.toBe(stopped);
  });

  it("fails the step with the failed reply when the model request fails", async () => {
    const failure = createAssistantMessage({
      type: "error",
      errorMessage: "overloaded",
    });
    const { result } = await runStep(
      stepInput({
        history: [user],
        client: fakeModelClient([{ type: "message", message: failure }]),
      }),
    );

    expect(result).toEqual({
      outcome: "failed",
      reply: failure,
      failure: { kind: "unknown", retryable: false, message: "overloaded" },
    });
  });

  it("throws instead of returning results when the step is aborted", async () => {
    const stopped = new Error("lease lost");
    const duringModel = new AbortController();
    const duringTools = new AbortController();
    const slow = tool("slow", {
      replay: "safe",
      execute: () => {
        duringTools.abort(stopped);
        return Promise.reject(new Error("aborted"));
      },
    });

    const modelStep = runStep(
      stepInput({
        history: [user],
        signal: duringModel.signal,
        client: fakeModelClient([
          {
            type: "error",
            errorMessage: "Request was aborted",
            stopReason: "aborted",
            onRequest: () => duringModel.abort(stopped),
          },
        ]),
      }),
    );
    const toolStep = runStep(
      stepInput({
        history: [user, replyWithCalls("slow")],
        tools: [slow],
        signal: duringTools.signal,
      }),
    );

    await expect(modelStep).rejects.toBe(stopped);
    await expect(toolStep).rejects.toBe(stopped);
  });

  it("runs beforeBatch once, then beforeCall, the call and afterCall for each call", async () => {
    const order: string[] = [];
    const returned = new Map<string, boolean>();
    const record = (name: string): ToolDefinition =>
      tool(name, {
        replay: "safe",
        execute: () => {
          order.push(`run ${name}`);
          return Promise.resolve({ content: [{ type: "text", text: name }] });
        },
      });
    const stop = (text: string) => ({
      content: [{ type: "text" as const, text }],
      isError: true,
    });

    const { result } = await runStep(
      stepInput({
        history: [
          user,
          replyWithCalls("blocked", "lookup", "send", "missing", "denied"),
        ],
        tools: [
          record("blocked"),
          record("lookup"),
          record("send"),
          record("denied"),
        ],
        hooks: {
          beforeBatch: (calls) => {
            order.push(
              `beforeBatch ${calls.map((call) => call.name).join(",")}`,
            );
            return Promise.resolve(new Map([["call-denied", stop("Denied.")]]));
          },
          beforeCall: (call) => {
            order.push(`beforeCall ${call.name}`);
            return Promise.resolve(
              call.name === "blocked"
                ? { result: stop("Blocked.") }
                : undefined,
            );
          },
          afterCall: ({ call, result: callResult, returned: didReturn }) => {
            order.push(`afterCall ${call.name}`);
            returned.set(call.name, didReturn);
            return Promise.resolve({
              result:
                call.name === "lookup"
                  ? { content: [{ type: "text", text: "lookup, checked" }] }
                  : callResult,
            });
          },
        },
      }),
    );

    // A call with no tool fails core's checks, so only afterCall sees it. A
    // call that beforeBatch skipped gets no beforeCall.
    expect(order[0]).toBe("beforeBatch blocked,lookup,send,denied");
    expect(order.slice(1).sort()).toEqual([
      "afterCall blocked",
      "afterCall denied",
      "afterCall lookup",
      "afterCall missing",
      "afterCall send",
      "beforeCall blocked",
      "beforeCall lookup",
      "beforeCall send",
      "run lookup",
      "run send",
    ]);
    for (const name of ["lookup", "send"]) {
      expect(order.indexOf(`beforeCall ${name}`)).toBeLessThan(
        order.indexOf(`run ${name}`),
      );
      expect(order.indexOf(`run ${name}`)).toBeLessThan(
        order.indexOf(`afterCall ${name}`),
      );
    }
    // Only the calls that ran returned their results.
    expect(Object.fromEntries(returned)).toEqual({
      blocked: false,
      denied: false,
      lookup: true,
      missing: false,
      send: true,
    });
    expect(result).toMatchObject({
      outcome: "continue",
      messages: [
        {
          toolCallId: "call-blocked",
          isError: true,
          content: [{ text: "Blocked." }],
        },
        {
          toolCallId: "call-lookup",
          isError: false,
          content: [{ text: "lookup, checked" }],
        },
        { toolCallId: "call-send", isError: false },
        { toolCallId: "call-missing", isError: true },
        {
          toolCallId: "call-denied",
          isError: true,
          content: [{ text: "Denied." }],
        },
      ],
    });
  });

  it("runs a message with a sequential tool one call at a time, each after the one before it ended", async () => {
    const order: string[] = [];
    const record = (name: string, sequential?: true): ToolDefinition => ({
      ...tool(name, {
        replay: "never",
        execute: () => {
          order.push(`run ${name}`);
          return Promise.resolve({ content: [{ type: "text", text: name }] });
        },
      }),
      ...(sequential ? { sequential } : undefined),
    });

    await runStep(
      stepInput({
        history: [user, replyWithCalls("read", "post", "list")],
        tools: [record("read"), record("post", true), record("list")],
        hooks: {
          beforeCall: (call) => {
            order.push(`beforeCall ${call.name}`);
            return Promise.resolve(undefined);
          },
          afterCall: ({ call, result }) => {
            order.push(`afterCall ${call.name}`);
            return Promise.resolve({ result });
          },
        },
      }),
    );

    // One sequential tool makes every call of the message wait its turn.
    expect(order).toEqual([
      "beforeCall read",
      "run read",
      "afterCall read",
      "beforeCall post",
      "run post",
      "afterCall post",
      "beforeCall list",
      "run list",
      "afterCall list",
    ]);
  });

  it("starts no later call of a sequential message after the deadline, nor the after-reply hook", async () => {
    const reached: string[] = [];
    const controller = new AbortController();
    const sequentialTool = (name: string, run: () => void): ToolDefinition => ({
      ...tool(name, {
        replay: "never",
        execute: () => {
          run();
          return Promise.resolve({ content: [{ type: "text", text: name }] });
        },
      }),
      sequential: true,
    });

    const { result, afterReply } = await runStep(
      stepInput({
        history: [user, replyWithCalls("post", "send")],
        afterReply: () => {
          reached.push("afterReply");
          return Promise.resolve([{ ...user, content: "Too late." }]);
        },
        tools: [
          sequentialTool("post", () => {
            reached.push("run post");
            controller.abort(new StepDeadlineError("deadline"));
          }),
          sequentialTool("send", () => reached.push("run send")),
        ],
        signal: controller.signal,
        hooks: {
          beforeCall: (call) => {
            reached.push(`beforeCall ${call.name}`);
            return Promise.resolve(undefined);
          },
          afterCall: ({ call, result, timedOut }) => {
            reached.push(`afterCall ${call.name} timedOut=${timedOut}`);
            return Promise.resolve({ result });
          },
        },
      }),
    );

    expect(reached).toEqual([
      "beforeCall post",
      "run post",
      "afterCall post timedOut=true",
      "afterCall send timedOut=false",
    ]);
    expect(afterReply).toEqual([]);
    expect(result).toMatchObject({
      messages: [
        // The deadline came during the call, so it timed out. Core gives no
        // text; the host's afterCall words it.
        { toolCallId: "call-post", isError: true, content: [] },
        // Pi's text for a call after the one that aborted the run.
        {
          toolCallId: "call-send",
          isError: true,
          content: [{ text: "No result provided" }],
        },
      ],
    });
  });

  it("fails the step when a tool hook throws, and runs no call when a before hook throws", async () => {
    const executed: string[] = [];
    const send = tool("send", {
      replay: "never",
      execute: () => {
        executed.push("send");
        return Promise.resolve({ content: [] });
      },
    });
    const failing = new Error("Hook failed");
    const steps = [
      { beforeCall: () => Promise.reject(failing) },
      { beforeBatch: () => Promise.reject(failing) },
      { afterCall: () => Promise.reject(failing) },
    ].map((hooks) =>
      runStep(
        stepInput({
          history: [user, replyWithCalls("send")],
          tools: [send],
          hooks,
        }),
      ),
    );

    for (const step of steps) {
      await expect(step).rejects.toBe(failing);
    }
    // Only the afterCall step ran the call.
    expect(executed).toEqual(["send"]);
  });

  it("reaches no later hook or tool when the Turn stops during a before hook", async () => {
    const reached: string[] = [];
    const send = tool("send", {
      replay: "never",
      execute: () => {
        reached.push("send");
        return Promise.resolve({ content: [] });
      },
    });
    const stopped = new Error("stopped");
    const stopDuring = (hook: "beforeCall" | "beforeBatch") => {
      const controller = new AbortController();
      const stop = () => controller.abort(stopped);
      return runStep(
        stepInput({
          history: [user, replyWithCalls("send")],
          tools: [send],
          signal: controller.signal,
          hooks: {
            beforeCall: () => {
              if (hook === "beforeCall") stop();
              return Promise.resolve(undefined);
            },
            beforeBatch: () => {
              reached.push("beforeBatch");
              if (hook === "beforeBatch") stop();
              return Promise.resolve(new Map());
            },
          },
        }),
      );
    };

    await expect(stopDuring("beforeBatch")).rejects.toBe(stopped);
    expect(reached).toEqual(["beforeBatch"]);
    await expect(stopDuring("beforeCall")).rejects.toBe(stopped);
    expect(reached).toEqual(["beforeBatch", "beforeBatch"]);
  });

  it.each([
    ["hangs past it", () => new Promise<never>(() => {})],
    [
      "rejects with its abort",
      (signal: AbortSignal) => Promise.reject(signal.reason),
    ],
  ])(
    "ends every call with a result that says it did not start when the deadline comes during a before hook that %s",
    async (_behavior, review) => {
      const reached: string[] = [];
      const send = tool("send", {
        replay: "never",
        execute: () => {
          reached.push("send");
          return Promise.resolve({ content: [] });
        },
      });
      const controller = new AbortController();

      const { result } = await runStep(
        stepInput({
          history: [user, replyWithCalls("send", "missing")],
          tools: [send],
          signal: controller.signal,
          hooks: {
            beforeBatch: (_calls, signal) => {
              controller.abort(new StepDeadlineError("deadline"));
              return review(signal);
            },
          },
        }),
      );

      expect(reached).toEqual([]);
      expect(result).toEqual({
        outcome: "continue",
        messages: [
          expect.objectContaining({
            toolCallId: "call-send",
            isError: true,
            content: [
              {
                type: "text",
                text: 'Tool call "send" did not start before the invocation limit. Call it again in a later step.',
              },
            ],
          }),
          // A call that core's checks ended keeps its result.
          expect.objectContaining({
            toolCallId: "call-missing",
            isError: true,
            content: [{ type: "text", text: "Tool missing not found" }],
          }),
        ],
      });
    },
  );

  describe("telemetry", () => {
    const toolSpans: ReturnType<typeof Sentry.spanToJSON>["attributes"][] = [];

    beforeAll(() => {
      const client = Sentry.init({
        dsn: "https://public@example.com/1",
        tracesSampleRate: 1,
        defaultIntegrations: false,
        transport: () => ({
          send: async () => ({ statusCode: 200 }),
          flush: async () => true,
        }),
      });
      client?.on("spanEnd", (span) => {
        const { attributes } = Sentry.spanToJSON(span);
        if (attributes["sentry.op"] === "gen_ai.execute_tool") {
          toolSpans.push(attributes);
        }
      });
    });

    afterAll(async () => {
      await Sentry.getClient()?.close();
    });

    it("puts the attributes that beforeCall gives on that call's span", async () => {
      const done = tool("lookup", {
        replay: "safe",
        execute: () => Promise.resolve({ content: [] }),
      });

      await runStep(
        stepInput({
          history: [user, replyWithCalls("lookup", "post")],
          tools: [done, { ...done, name: "post", sequential: true }],
          hooks: {
            beforeCall: (call) =>
              Promise.resolve({
                spanAttributes: { "app.test.call": call.name },
              }),
          },
        }),
      );

      expect(
        toolSpans.map((attributes) => [
          attributes["gen_ai.tool.call.id"],
          attributes["app.test.call"],
        ]),
      ).toEqual([
        ["call-lookup", "lookup"],
        ["call-post", "post"],
      ]);
    });
  });
});
