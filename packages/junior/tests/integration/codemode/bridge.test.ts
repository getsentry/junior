import { afterEach, describe, expect, it, vi } from "vitest";
import { guardianAppDeps } from "../../fixtures/guardian-gate";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { createLocalSource } from "@sentry/junior-plugin-api";
import { Type } from "@sinclair/typebox";
import { http } from "msw";
import * as z from "zod";
import { createResumeState } from "@/chat/agent/resume";
import {
  CODE_MODE_SCRIPT_TIMEOUT_MS,
  runCodeModeScript,
} from "@/chat/codemode/bridge";
import { createCurrentGuardian } from "@/chat/guardian/current";
import { createToolActionReview } from "@/chat/guardian/gate";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import type { ToolActionReviewer } from "@/chat/guardian/proposal";
import { SkillSandbox } from "@/chat/sandbox/skill-sandbox";
import { TURN_LIMIT_WRAP_UP_MESSAGE } from "@/chat/services/turn-limit";
import { turnBehavior } from "@/chat/conversations/kind-behavior";
import { createTools, createToolState } from "@/chat/tool-support/create-tools";
import { tool, type AnyToolDefinition } from "@/chat/tool-support/definition";
import { planToolExposure } from "@/chat/tool-exposure";
import { createToolPipeline } from "@/chat/tool-support/pi-tool-adapter";
import { mswServer } from "../../msw/server";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

const ROOT_TURN_TOOLS = turnBehavior({
  kind: "thread",
  hasParent: false,
  personInput: true,
}).tools;

const CONVERSATION_ID = "local:test:codemode-bridge";
const DESTINATION = {
  platform: "local",
  conversationId: CONVERSATION_ID,
} as const;
const SOURCE = createLocalSource(CONVERSATION_ID);
const CODEMODE_CALL_ID = "call-codemode";

const REVIEWED_ANNOTATIONS = {
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
  readOnlyHint: false,
} as const;

function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => {
    resolve = done;
  });
  return { promise, resolve };
}

/**
 * Guardian's model review is the only faked edge. It denies posts to
 * `#public` and allows everything else.
 */
function fakeGuardian() {
  return vi.fn<ToolActionReviewer["review"]>(async (proposal) =>
    proposal.input["channel"] === "#public"
      ? {
          decision: "deny",
          reason: "Private data would go to a public channel.",
          riskLevel: "high",
          rule: "data_exposure",
          userAuthorization: "low",
        }
      : {
          decision: "allow",
          reason: "The user asked for this.",
          riskLevel: "low",
          rule: "none",
          userAuthorization: "high",
        },
  );
}

function pipelineFor(
  review: ReturnType<typeof fakeGuardian>,
  options: { onToolCall?: () => void | Promise<void> } = {},
) {
  const actionReview = createToolActionReview({
    context: {
      actor: { platform: "local", userId: "local-user" },
      conversationId: CONVERSATION_ID,
      ...guardianAppDeps(testApp(), CONVERSATION_ID),
      destination: DESTINATION,
      source: SOURCE,
      userIntent: () => "Look up the customers and post a summary to #team.",
    },
    onFatal: () => undefined,
    onDecision: async () => undefined,
    guardian: (batch) => createCurrentGuardian({ review }, batch),
  });
  return createToolPipeline(testApp(), {
    actionReview,
    catalogTools: {},
    conversationPrivacy: "private",
    onToolCall: options.onToolCall,
    sandbox: new SkillSandbox([], []),
    spanContext: {},
  });
}

function turnCount() {
  return createResumeState(testApp(), {
    maxSlicesPerTurn: testApp().config.bot.maxSlicesPerTurn,
    historySeqs: [],
    checkpoint: { resumed: false, sliceId: 1 },
    conversationId: CONVERSATION_ID,
    destination: DESTINATION,
    durability: {},
    recordActiveMcpProviders: async () => undefined,
    runSource: SOURCE,
    startedAtMs: Date.now(),
    surface: "internal",
    turnId: "turn-codemode",
  });
}

/** A reviewed write that records each post it makes. */
function postTool(posts: Array<{ channel: string; text: string }>) {
  return tool({
    annotations: REVIEWED_ANNOTATIONS,
    approvalMode: "review",
    description: "Post a message to a channel.",
    inputSchema: Type.Object({ channel: Type.String(), text: Type.String() }),
    execute: async (input) => {
      posts.push(input);
      return { posted: true, channel: input.channel };
    },
  }) as AnyToolDefinition;
}

/** A tool that runs until the host aborts it. */
function waitTool(entered: () => void) {
  return tool({
    description: "Wait for a long job.",
    inputSchema: Type.Object({}),
    execute: async (_input, { signal }) => {
      entered();
      await new Promise((_, reject) => {
        signal?.addEventListener("abort", () => reject(signal.reason), {
          once: true,
        });
      });
    },
  }) as AnyToolDefinition;
}

describe("Code Mode bridge", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("reviews one drain as a batch and runs its calls in parallel", async () => {
    const review = fakeGuardian();
    const resume = turnCount();
    const allStarted = deferred();
    let started = 0;
    const lookup = tool({
      annotations: REVIEWED_ANNOTATIONS,
      approvalMode: "review",
      description: "Look up one customer.",
      inputSchema: Type.Object({ id: Type.String() }),
      execute: async ({ id }) => {
        started += 1;
        if (started === 3) {
          allStarted.resolve();
        }
        // Each call waits until all three run, so they must overlap.
        await allStarted.promise;
        return { id, healthy: true };
      },
    }) as AnyToolDefinition;

    const result = await runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: resume.countToolCall,
      modelOnlyTools: [],
      pipeline: pipelineFor(review),
      source: `
        const customers = await Promise.all(
          ["a", "b", "c"].map((id) => tools.lookup({ id })),
        );
        return customers.map((customer) => customer.id);
      `,
      toolCallId: CODEMODE_CALL_ID,
      tools: { lookup },
    });

    expect(result).toEqual({
      ok: true,
      value: ["a", "b", "c"],
      output: "",
      calls: [1, 2, 3].map((n) => ({
        id: `${CODEMODE_CALL_ID}/c${n}`,
        toolName: "lookup",
        status: "ok",
      })),
    });
    expect(review).toHaveBeenCalledTimes(3);
    // The three nested calls count toward the Turn's tool-call total.
    expect(resume.countToolCall()).toBe(4);
  });

  it("lets a script run sequential tools at the same time", async () => {
    // `executionMode: "sequential"` orders direct calls only. In a script,
    // `Promise.all` overlaps the calls.
    const bothStarted = deferred();
    let started = 0;
    const edit = tool({
      description: "Edit a file in the Sandbox.",
      executionMode: "sequential",
      inputSchema: Type.Object({ path: Type.String() }),
      execute: async ({ path }) => {
        started += 1;
        if (started === 2) {
          bothStarted.resolve();
        }
        // Each call waits until both run, so they must overlap.
        await bothStarted.promise;
        return { path };
      },
    }) as AnyToolDefinition;

    const result = await runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: turnCount().countToolCall,
      modelOnlyTools: [],
      pipeline: pipelineFor(fakeGuardian()),
      source: `
        await Promise.all(["a", "b"].map((path) => tools.edit({ path })));
      `,
      toolCallId: CODEMODE_CALL_ID,
      tools: { edit },
    });

    expect(result.calls.map((call) => call.status)).toEqual(["ok", "ok"]);
  });

  it("refuses model-only tools inside the script", async () => {
    const spawnAgent = vi.fn();
    const registry = createTools(
      [],
      {},
      {
        app: testApp(),
        conversationId: CONVERSATION_ID,
        destination: DESTINATION,
        egress: {
          async fetch() {
            return new Response("ok");
          },
        },
        source: SOURCE,
        spawnAgent,
        turnTools: ROOT_TURN_TOOLS,
        workspace: {} as never,
      },
      { toolState: createToolState() },
    );
    const { directTools, scriptTools } = planToolExposure(registry);
    const modelOnlyTools = Object.keys(directTools).filter(
      (name) => !Object.hasOwn(scriptTools, name),
    );

    const result = await runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: turnCount().countToolCall,
      modelOnlyTools,
      pipeline: pipelineFor(fakeGuardian()),
      source: `
        try {
          await tools.startAgent({ task: "Inspect the failing checks." });
        } catch (error) {
          return error.message;
        }
      `,
      toolCallId: CODEMODE_CALL_ID,
      tools: scriptTools,
    });

    expect(result).toMatchObject({
      ok: true,
      value:
        "startAgent does not run in a script. Call it directly, outside the script.",
      calls: [{ toolName: "startAgent", status: "error" }],
    });

    // A name that no tool has still gets pi's error.
    const uncaught = await runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: turnCount().countToolCall,
      modelOnlyTools,
      pipeline: pipelineFor(fakeGuardian()),
      source: `await tools.startAgents({ task: "Inspect the failing checks." });`,
      toolCallId: CODEMODE_CALL_ID,
      tools: scriptTools,
    });

    expect(uncaught.error?.kind).toBe("missing_tool");

    // pi names close tools by substring only. A typo gets Junior's hint.
    const typo = await runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: turnCount().countToolCall,
      modelOnlyTools,
      pipeline: pipelineFor(fakeGuardian()),
      source: `await tools.systemTiem({});`,
      toolCallId: CODEMODE_CALL_ID,
      tools: scriptTools,
    });

    expect(typo.error?.kind).toBe("missing_tool");
    expect(typo.error?.message).toMatch(
      /^TypeError: tools\.systemTiem does not exist\..*\nDid you mean `tools\.systemTime`\?$/s,
    );
    expect(spawnAgent).not.toHaveBeenCalled();
  });

  it("redirects a catalog dispatcher call to the call to make instead", async () => {
    const review = fakeGuardian();
    const resume = turnCount();
    const lookup = tool({
      description: "Look up one customer.",
      inputSchema: Type.Object({ id: Type.String() }),
      execute: async ({ id }) => ({ id }),
    }) as AnyToolDefinition;

    const result = await runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: resume.countToolCall,
      modelOnlyTools: ["executeTool", "searchTools"],
      pipeline: pipelineFor(review),
      // The script hides the failures, so only the call list shows them.
      source: `
        const found = await tools
          .executeTool({ tool_name: "lookup", arguments: { id: "a" } })
          .catch(() => null);
        await tools.searchTools({ query: "customers" }).catch(() => null);
        // Never awaited, so it never starts, but it keeps its error.
        tools.executeTool({ tool_name: "startAgent", arguments: {} });
        return found;
      `,
      toolCallId: CODEMODE_CALL_ID,
      tools: { lookup },
    });

    expect(result).toMatchObject({
      ok: true,
      value: null,
      calls: [
        {
          toolName: "executeTool",
          status: "error",
          error:
            "executeTool does not run in a script. Call tools.lookup(arguments) directly, with only the object from the executeTool arguments field.",
        },
        {
          toolName: "searchTools",
          status: "error",
          error: expect.stringContaining(
            "searchTools does not run in a script. Call it directly before the script",
          ),
        },
        {
          toolName: "executeTool",
          status: "not_started",
          error:
            "executeTool does not run in a script, and startAgent is not a script tool. Call startAgent outside the script.",
        },
      ],
    });
    // Nothing ran, so nothing was reviewed or counted.
    expect(review).not.toHaveBeenCalled();
    expect(resume.countToolCall()).toBe(1);
  });

  it("gives a script the result of an MCP tool, not only its cards", async () => {
    const mcpUrl = "https://mcp.ci.example.com/mcp";
    const server = new McpServer({ name: "ci-test", version: "1.0.0" });
    server.registerTool(
      "pipelines",
      {
        description: "List pipelines",
        inputSchema: {},
        outputSchema: { pipelines: z.array(z.string()) },
      },
      () => ({
        content: [{ type: "text", text: '{"pipelines":["filestore"]}' }],
        structuredContent: { pipelines: ["filestore"] },
      }),
    );
    server.registerTool(
      "status",
      { description: "Show status", inputSchema: {} },
      () => ({ content: [{ type: "text", text: "all green" }] }),
    );
    const transport = new WebStandardStreamableHTTPServerTransport({
      enableJsonResponse: true,
      sessionIdGenerator: () => "ci-test-session",
    });
    await server.connect(transport);
    mswServer.use(
      http.all(mcpUrl, async ({ request }) => transport.handleRequest(request)),
    );
    const manager = new McpToolManager(testApp(), [
      {
        dir: "/plugins/ci",
        skillsDir: "/plugins/ci/skills",
        manifest: {
          name: "ci",
          displayName: "CI",
          description: "CI MCP provider",
          configKeys: [],
          mcp: { transport: "http", url: mcpUrl },
        },
      },
    ]);
    try {
      expect(await manager.activateProvider("ci")).toBe(true);
      const registry = createTools(
        [],
        {},
        {
          app: testApp(),
          conversationId: CONVERSATION_ID,
          destination: DESTINATION,
          egress: {
            async fetch() {
              return new Response("ok");
            },
          },
          mcpToolManager: manager,
          source: SOURCE,
          turnTools: ROOT_TURN_TOOLS,
          workspace: {} as never,
        },
        { toolState: createToolState() },
      );
      const { scriptTools } = planToolExposure(registry);

      const result = await runCodeModeScript({
        maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
        countToolCall: turnCount().countToolCall,
        modelOnlyTools: [],
        pipeline: pipelineFor(fakeGuardian()),
        source: `
          const [pipelines, status] = await Promise.all([
            tools.callMcpTool({ tool_name: "mcp__ci__pipelines", arguments: {} }),
            tools.callMcpTool({ tool_name: "mcp__ci__status", arguments: {} }),
          ]);
          return { pipelines: pipelines.result, status: status.result };
        `,
        toolCallId: CODEMODE_CALL_ID,
        tools: scriptTools,
      });

      expect(result).toMatchObject({
        ok: true,
        value: { pipelines: { pipelines: ["filestore"] }, status: "all green" },
      });
    } finally {
      await manager.close();
      await transport.close();
    }
  });

  it("rejects only the denied call and keeps its marker", async () => {
    const review = fakeGuardian();
    const posts: Array<{ channel: string; text: string }> = [];

    const result = await runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: turnCount().countToolCall,
      modelOnlyTools: [],
      pipeline: pipelineFor(review),
      source: `
        const settled = await Promise.allSettled([
          tools.post({ channel: "#team", text: "summary" }),
          tools.post({ channel: "#public", text: "summary" }),
        ]);
        await tools.post({ channel: "#team", text: "done" });
        return settled.map((entry) => entry.status);
      `,
      toolCallId: CODEMODE_CALL_ID,
      tools: { post: postTool(posts) },
    });

    expect(result.value).toEqual(["fulfilled", "rejected"]);
    expect(posts).toEqual([
      { channel: "#team", text: "summary" },
      { channel: "#team", text: "done" },
    ]);
    expect(result.calls.map(({ id, status }) => ({ id, status }))).toEqual([
      { id: `${CODEMODE_CALL_ID}/c1`, status: "ok" },
      { id: `${CODEMODE_CALL_ID}/c2`, status: "rejected" },
      { id: `${CODEMODE_CALL_ID}/c3`, status: "ok" },
    ]);
    const rejected = result.calls[1]!;
    expect(rejected.error).toContain(
      "Reason: Private data would go to a public channel.",
    );
    expect(rejected.guardianActionRejection).toMatchObject({
      decision: "deny",
      priorRejection: { input: { channel: "#public", text: "summary" } },
      version: 1,
    });
    // The third call came from a later drain, so Guardian saw the earlier
    // calls of the script with their status.
    expect(review.mock.calls[2]![0].script?.calls).toEqual([
      expect.objectContaining({ status: "completed", toolName: "post" }),
      expect.objectContaining({ status: "rejected", toolName: "post" }),
    ]);
  });

  it.each([
    [
      "parallel",
      `return await Promise.allSettled(
        ["#a", "#b", "#c", "#d"].map((channel) =>
          tools.post({ channel, text: "summary" }),
        ),
      );`,
    ],
    [
      "sequential",
      `for (const channel of ["#a", "#b", "#c", "#d"]) {
        try {
          await tools.post({ channel, text: "summary" });
        } catch {}
      }`,
    ],
  ])("counts a %s script as one attempt", async (_order, source) => {
    const review = vi.fn<ToolActionReviewer["review"]>(async () => ({
      decision: "ask",
      reason: "The user did not name these channels.",
      riskLevel: "medium",
      rule: "none",
      userAuthorization: "low",
    }));
    const posts: Array<{ channel: string; text: string }> = [];

    const result = await runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: turnCount().countToolCall,
      modelOnlyTools: [],
      pipeline: pipelineFor(review),
      source,
      toolCallId: CODEMODE_CALL_ID,
      tools: { post: postTool(posts) },
    });

    expect(posts).toEqual([]);
    expect(result.calls.map((call) => call.status)).toEqual(
      Array(4).fill("rejected"),
    );
    // Each call gets the confirmation text. None reaches the limit.
    const errors = new Set(result.calls.map((call) => call.error));
    expect(errors.size).toBe(1);
    const [error] = errors;
    expect(error).toContain("explicit user confirmation is required");
    expect(error).not.toContain("rejected three consecutive");
  });

  it("refuses a drain over the batch limit before any review", async () => {
    const review = fakeGuardian();
    const onToolCall = vi.fn();
    const posts: Array<{ channel: string; text: string }> = [];

    const result = await runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: turnCount().countToolCall,
      modelOnlyTools: [],
      pipeline: pipelineFor(review, { onToolCall }),
      source: `
        const settled = await Promise.allSettled(
          Array.from({ length: 11 }, (_, n) =>
            tools.post({ channel: "#team", text: String(n) }),
          ),
        );
        return settled[0].reason.message;
      `,
      toolCallId: CODEMODE_CALL_ID,
      tools: { post: postTool(posts) },
    });

    expect(result.value).toContain("Too many tool calls at once (11)");
    expect(result.calls).toHaveLength(11);
    expect(new Set(result.calls.map((call) => call.status))).toEqual(
      new Set(["error"]),
    );
    expect(review).not.toHaveBeenCalled();
    expect(onToolCall).not.toHaveBeenCalled();
    expect(posts).toEqual([]);
  });

  it("asks the model to wrap up when a script reaches the turn limit", async () => {
    const resume = turnCount();
    // Earlier calls and the codemode call leave one call in the budget.
    for (let n = 1; n < testApp().config.bot.maxToolCallsPerTurn; n += 1) {
      resume.countToolCall();
    }
    let ran = 0;
    const check = tool({
      description: "Check something.",
      inputSchema: Type.Object({}),
      execute: async () => {
        ran += 1;
        return { checked: true };
      },
    }) as AnyToolDefinition;

    const result = await runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: resume.countToolCall,
      modelOnlyTools: [],
      pipeline: pipelineFor(fakeGuardian()),
      source: `
        for (let n = 0; n < 3; n++) {
          await tools.check({}).catch(() => {});
        }
      `,
      toolCallId: CODEMODE_CALL_ID,
      tools: { check },
    });

    // Past the limit, a call gets the same wrap-up message as a blocked
    // direct call, not a terminal error.
    expect(ran).toBe(1);
    expect(result.calls).toEqual([
      { id: `${CODEMODE_CALL_ID}/c1`, toolName: "check", status: "ok" },
      ...[2, 3].map((n) => ({
        id: `${CODEMODE_CALL_ID}/c${n}`,
        toolName: "check",
        status: "error",
        error: TURN_LIMIT_WRAP_UP_MESSAGE,
      })),
    ]);
  });

  it("ends a script at the deadline and reports the call it cut off", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const entered = deferred();

    const run = runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: turnCount().countToolCall,
      modelOnlyTools: [],
      pipeline: pipelineFor(fakeGuardian()),
      source: `await tools.wait({});`,
      toolCallId: CODEMODE_CALL_ID,
      tools: { wait: waitTool(entered.resolve) },
    });
    await entered.promise;
    await vi.advanceTimersByTimeAsync(CODE_MODE_SCRIPT_TIMEOUT_MS);
    const result = await run;

    expect(result).toMatchObject({
      ok: false,
      error: { kind: "timeout" },
      calls: [{ id: `${CODEMODE_CALL_ID}/c1`, status: "interrupted" }],
    });
  });

  it("settles pending calls when the Run aborts", async () => {
    const controller = new AbortController();
    const firstEntered = deferred();
    const secondEntered = deferred();

    const run = runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: turnCount().countToolCall,
      modelOnlyTools: [],
      pipeline: pipelineFor(fakeGuardian()),
      signal: controller.signal,
      source: `await Promise.all([tools.first({}), tools.second({})]);`,
      toolCallId: CODEMODE_CALL_ID,
      tools: {
        first: waitTool(firstEntered.resolve),
        second: waitTool(secondEntered.resolve),
      },
    });
    await Promise.all([firstEntered.promise, secondEntered.promise]);
    controller.abort(new Error("Run yielded"));
    const result = await run;

    expect(result).toMatchObject({
      ok: false,
      error: { kind: "aborted", message: "Run yielded" },
      calls: [
        { toolName: "first", status: "interrupted" },
        { toolName: "second", status: "interrupted" },
      ],
    });
  });

  it("does not wait long for a call that ignores the abort before it runs", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const controller = new AbortController();
    const entered = deferred();
    const execute = vi.fn();
    // A hook before action review that never returns.
    const onToolCall = () => {
      entered.resolve();
      return new Promise<void>(() => undefined);
    };

    const run = runCodeModeScript({
      maxToolCallsPerTurn: testApp().config.bot.maxToolCallsPerTurn,
      countToolCall: turnCount().countToolCall,
      modelOnlyTools: [],
      pipeline: pipelineFor(fakeGuardian(), { onToolCall }),
      signal: controller.signal,
      source: `await tools.lookup({});`,
      toolCallId: CODEMODE_CALL_ID,
      tools: {
        lookup: tool({
          description: "Look up a record.",
          inputSchema: Type.Object({}),
          execute,
        }) as AnyToolDefinition,
      },
    });
    await entered.promise;
    controller.abort(new Error("Run yielded"));
    // Past the bridge's short settle grace, far below the script deadline.
    await vi.advanceTimersByTimeAsync(5_000);
    const result = await run;

    expect(result).toMatchObject({
      ok: false,
      error: { kind: "aborted" },
      calls: [{ toolName: "lookup", status: "not_started" }],
    });
    expect(execute).not.toHaveBeenCalled();
  });
});
