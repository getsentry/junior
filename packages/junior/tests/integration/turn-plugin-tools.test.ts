import type { JsonObject } from "@earendil-works/pi-ai";
import { eq } from "drizzle-orm";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
} from "vitest";
import * as z from "zod";
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
  type PluginRegistration,
} from "@sentry/junior-plugin-api";
import { defineJuniorPlugins } from "@/app";
import type { AppContext } from "@/app/context-types";
import type { ClaimedTurn } from "@/core/turn/state";
import { juniorTodos } from "@/db/schema";
import { findStepToolPlan } from "@/turn-steps/tool-plan";
import {
  modelRejected,
  setModelReplies,
  setModelRules,
} from "../fixtures/ai-emulator";
import {
  mockGuardianModel,
  type GuardianReview,
} from "../fixtures/guardian-model";
import { createAssistantMessage } from "../fixtures/model-stream";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { resetTestEnv } from "../fixtures/stub-env";
import {
  ACTOR,
  createTurnHarness,
  hostTurnTools,
  turnContext,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { resetSlackApiMockState } from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";

const testApp = useAppContext();

// The plugin tools of a core Turn, as the app builds them: main's direct
// plugin tools, the catalog tools through `searchTools` and `executeTool`,
// the plugin hooks around every call, and a plugin tool's sign-in through
// the host's gate. Only Slack and the model are fakes.

const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;

let harness: TurnHarness;
// The app that startHarness built with the test's plugins.
let app: AppContext;

// The claim of each step that the harness built tools for.
let stepClaims: ClaimedTurn[];

async function startHarness(plugins: PluginRegistration[] = []) {
  ({ context: app } = await createTestApp({
    plugins: defineJuniorPlugins(plugins),
  }));
  const tools = hostTurnTools(app);
  stepClaims = [];
  harness = await createTurnHarness(app, {
    tools: (claim, inputs, wake, client) => {
      stepClaims.push(claim);
      return tools(claim, inputs, wake, client);
    },
  });
  onTestFinished(() => harness.close());
}

// No step's tool plan outlives its step.
function plansLeft() {
  return stepClaims.filter((claim) => findStepToolPlan(app, claim));
}

function callReply(name: string, args: JsonObject = {}) {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name, arguments: args, id: `call-${name}` }],
  });
}

const done = createAssistantMessage({ type: "text", text: "Done." });

async function toolResults() {
  return (await harness.history()).filter(
    (message) => message.role === "toolResult",
  );
}

// A plugin with direct tools that give back the input they ran with, a
// deferred tool, and hooks that change each call of its direct tools.
const hooksPlugin = defineJuniorPlugin({
  manifest: {
    name: "hooks",
    displayName: "Hooks",
    description: "Plugin hook test tools",
  },
  hooks: {
    tools: () => ({
      echo: definePluginTool({
        exposure: "direct",
        annotations: READ_ONLY,
        outputSchema: pluginToolOutputSchema,
        description: "Give back the input.",
        inputSchema: z.object({ text: z.string() }),
        execute: (input) => ({ input }),
      }),
      post: definePluginTool({
        exposure: "direct",
        annotations: { ...READ_ONLY, readOnlyHint: false },
        outputSchema: pluginToolOutputSchema,
        description: "Post to a channel.",
        inputSchema: z.object({ channel: z.string() }),
        execute: (input) => ({ input }),
      }),
      hidden: definePluginTool({
        annotations: READ_ONLY,
        outputSchema: pluginToolOutputSchema,
        description: "Only in the catalog.",
        inputSchema: z.object({}),
        execute: () => ({ ok: true }),
      }),
    }),
    beforeToolExecute({ decision, env, tool }) {
      if (tool.name === "systemTime") {
        decision.deny("Time is off limits.");
        return;
      }
      if (tool.name === "hooks_post") {
        decision.replaceInput({ channel: "private" });
        return;
      }
      if (tool.name !== "hooks_echo") return;
      decision.replaceInput({ text: `${String(tool.input["text"])}!` });
      env.set("HOOK_TOKEN", "from-hook");
    },
    afterToolExecute({ decision, tool }) {
      if (tool.name === "hooks_echo") decision.nudge("Echo checked.");
    },
  },
});

// A plugin with only catalog tools: one that needs review, and one that its
// `disabledTools` hook turns off. `onBuild` counts each build of its tools.
function catalogPlugin(onBuild: () => void = () => {}) {
  return defineJuniorPlugin({
    manifest: {
      name: "catalog",
      displayName: "Catalog",
      description: "Catalog test tools",
    },
    hooks: {
      tools: () => {
        onBuild();
        return {
          lookup: definePluginTool({
            annotations: { ...READ_ONLY, readOnlyHint: false },
            outputSchema: pluginToolOutputSchema,
            description: "Look up a record.",
            inputSchema: z.object({ id: z.string() }),
            execute: (input) => ({ input }),
          }),
          locked: definePluginTool({
            annotations: READ_ONLY,
            outputSchema: pluginToolOutputSchema,
            description: "A locked tool.",
            inputSchema: z.object({}),
            execute: () => ({ ok: true }),
          }),
        };
      },
      disabledTools: () => ({ locked: "Locked in tests." }),
      beforeToolExecute({ decision, tool }) {
        if (tool.name !== "catalog_lookup") return;
        decision.replaceInput({ id: `${String(tool.input["id"])}-hooked` });
      },
    },
  });
}

describe("the plugin tools of a core Turn", () => {
  beforeEach(() => {
    resetSlackApiMockState();
  });

  afterEach(() => resetTestEnv());

  it("runs main's direct To-do tool with no review, and it saves the To-do", async () => {
    await startHarness();
    const reviews = mockGuardianModel([]);
    await setModelReplies([
      callReply("todos_updateTodos", { add: [{ title: "Ship the fix" }] }),
      done,
    ]);
    const { turnId } = await harness.send({ text: "Track the fix." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(toolResults()).resolves.toMatchObject([
      { toolName: "todos_updateTodos", isError: false },
    ]);
    const todos = await testApp()
      .sql.db()
      .select({ title: juniorTodos.title })
      .from(juniorTodos)
      .where(eq(juniorTodos.conversationId, harness.conversationId));
    expect(todos).toEqual([{ title: "Ship the fix" }]);
    expect(reviews).toHaveLength(0);
  });

  it("runs plugin hooks around each call, and names executeTool for a catalog tool", async () => {
    await startHarness([hooksPlugin]);
    await setModelReplies([
      callReply("hooks_echo", { text: "hi" }),
      callReply("systemTime", { timezone: "UTC" }),
      callReply("hooks_hidden"),
      done,
    ]);
    const { turnId } = await harness.send({ text: "Echo it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const [echo, time, hidden] = await toolResults();
    // The tool ran with the hook's input and env, and the note follows.
    expect(echo).toMatchObject({
      toolName: "hooks_echo",
      isError: false,
      details: { input: { text: "hi!", env: { HOOK_TOKEN: "from-hook" } } },
    });
    expect(JSON.stringify(echo?.content)).toContain(
      '<plugin-note plugin=\\"hooks\\">Echo checked.</plugin-note>',
    );
    expect(time).toMatchObject({ toolName: "systemTime", isError: true });
    expect(JSON.stringify(time?.content)).toContain("Time is off limits.");
    expect(hidden).toMatchObject({
      toolName: "hooks_hidden",
      isError: true,
      content: [
        {
          type: "text",
          text: "`hooks_hidden` is a catalog tool, not in your tool list. Call executeTool with tool_name `hooks_hidden` and the same arguments.",
        },
      ],
    });
  });

  it("runs a catalog tool through executeTool, with the hooks and review of that tool", async () => {
    let builds = 0;
    await startHarness([catalogPlugin(() => (builds += 1))]);
    const reviews = mockGuardianModel(["allow"]);
    await setModelReplies([
      callReply("executeTool", {
        tool_name: "catalog_lookup",
        arguments: { id: "a1" },
      }),
      done,
    ]);
    const { turnId } = await harness.send({ text: "Look it up." });

    await harness.runUntilIdle();

    const turn = await harness.turn(turnId);
    expect(turn.state).toBe("completed");
    // Guardian decides the target tool and the input that the hook replaced.
    expect(reviews).toEqual([
      expect.objectContaining({
        action: expect.objectContaining({
          input: { id: "a1-hooked" },
          tool: "catalog_lookup",
        }),
      }),
    ]);
    await expect(toolResults()).resolves.toMatchObject([
      {
        toolName: "executeTool",
        isError: false,
        details: { input: { id: "a1-hooked" } },
      },
    ]);
    // The step's tools build main's plugin tools once, and its prompt reads
    // that plan, which ends with the step.
    expect(builds).toBe(turn.stepSeq);
    expect(stepClaims).toHaveLength(turn.stepSeq);
    expect(plansLeft()).toEqual([]);
    expect(await harness.history()).toContainEqual(
      turnContext(
        "<disabled-tools>",
        "`catalog_locked`: Locked in tests.",
        "</disabled-tools>",
      ),
    );
  });

  it("drops the step's tool plan when its model request fails", async () => {
    await startHarness([catalogPlugin()]);
    // The model rejects the request, which fails the step and the Turn.
    await setModelRules([modelRejected()]);
    const { turnId } = await harness.send({ text: "Look it up." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
    });
    expect(stepClaims.length).toBeGreaterThan(0);
    expect(plansLeft()).toEqual([]);
  });

  it("refuses a disabled catalog tool and an unknown name, and searchTools lists a source", async () => {
    await startHarness([catalogPlugin()]);
    await setModelReplies([
      callReply("executeTool", { tool_name: "catalog_locked" }),
      callReply("executeTool", { tool_name: "catalog_lookp" }),
      callReply("searchTools", { source: "catalog" }),
      done,
    ]);
    const { turnId } = await harness.send({ text: "Try them." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const [locked, unknown, search] = await toolResults();
    expect(locked).toMatchObject({
      isError: true,
      content: [
        {
          type: "text",
          text: "catalog_locked is disabled in this Turn. Locked in tests. Do not call it again in this Turn.",
        },
      ],
    });
    expect(unknown).toMatchObject({ isError: true });
    expect(JSON.stringify(unknown?.content)).toContain(
      "Call executeTool again with the exact name as tool_name.",
    );
    expect(JSON.stringify(unknown?.content)).toContain("catalog_lookup");
    expect(search).toMatchObject({
      isError: false,
      details: {
        source: "catalog",
        tools: [
          expect.objectContaining({ tool_name: "catalog_locked" }),
          expect.objectContaining({ tool_name: "catalog_lookup" }),
        ],
      },
    });
  });

  it("reviews the input that a hook replaced, which is the input that runs", async () => {
    await startHarness([hooksPlugin]);
    const reviews = mockGuardianModel(["allow"]);
    await setModelReplies([
      callReply("hooks_post", { channel: "public" }),
      done,
    ]);
    const { turnId } = await harness.send({ text: "Post it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(reviews).toEqual([
      expect.objectContaining({
        action: expect.objectContaining({ input: { channel: "private" } }),
      }),
    ]);
    await expect(toolResults()).resolves.toMatchObject([
      {
        toolName: "hooks_post",
        isError: false,
        details: { input: { channel: "private" } },
      },
    ]);
  });

  it("runs the calls of a message at the same time, each after its own review", async () => {
    // The inputs that Guardian had reviewed when each call ran.
    const reviewedWhenRun = new Map<string, unknown[]>();
    let reviews: GuardianReview[] = [];
    await startHarness([
      defineJuniorPlugin({
        manifest: {
          name: "ordered",
          displayName: "Ordered",
          description: "Ordered test tools",
        },
        hooks: {
          tools: () => ({
            post: definePluginTool({
              exposure: "direct",
              annotations: { ...READ_ONLY, readOnlyHint: false },
              outputSchema: pluginToolOutputSchema,
              description: "Post a message.",
              inputSchema: z.object({ text: z.string() }),
              execute: (input) => {
                reviewedWhenRun.set(
                  input.text,
                  reviews.map((review) => review.action["input"]),
                );
                return { input };
              },
            }),
          }),
        },
      }),
    ]);
    reviews = mockGuardianModel(["allow", "allow"]);
    await setModelReplies([
      createAssistantMessage({
        type: "toolCalls",
        calls: [
          { name: "ordered_post", arguments: { text: "one" }, id: "call-1" },
          { name: "ordered_post", arguments: { text: "two" }, id: "call-2" },
        ],
      }),
      done,
    ]);
    const { turnId } = await harness.send({ text: "Post both." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    expect(reviews).toHaveLength(2);
    for (const text of ["one", "two"]) {
      expect(reviewedWhenRun.get(text)).toContainEqual({ text });
    }
  });

  it("gives a plugin tool's sign-in to the gate, which sends the person a link", async () => {
    resetTestEnv({
      EVAL_OAUTH_CLIENT_ID: "eval-oauth-client",
      EVAL_OAUTH_CLIENT_SECRET: "eval-oauth-secret",
      JUNIOR_BASE_URL: "https://junior.example.com",
      JUNIOR_SECRET: "test-secret",
    });
    await startHarness([
      defineJuniorPlugin({
        manifest: {
          name: "eval-oauth",
          displayName: "Eval OAuth",
          description: "Eval OAuth fixture",
          credentials: {
            type: "oauth-bearer",
            domains: ["example.com"],
            authTokenEnv: "EVAL_OAUTH_ACCESS_TOKEN",
          },
          oauth: {
            clientIdEnv: "EVAL_OAUTH_CLIENT_ID",
            clientSecretEnv: "EVAL_OAUTH_CLIENT_SECRET",
            authorizeEndpoint:
              "https://example.com/junior-eval-oauth/oauth/authorize",
            tokenEndpoint: "https://example.com/junior-eval-oauth/oauth/token",
            scope: "read",
          },
        },
        hooks: {
          resolveOAuthAccount: () => ({ id: "eval-account-1" }),
          tools: () => ({
            issues: definePluginTool({
              exposure: "direct",
              annotations: READ_ONLY,
              outputSchema: pluginToolOutputSchema,
              description: "List the issues.",
              inputSchema: z.object({}),
              execute: async (_input, _options, ctx) => {
                const response = await ctx.egress.fetch({
                  operation: "list",
                  provider: "eval-oauth",
                  request: new Request("https://example.com/api/issues"),
                });
                return { status: response.status };
              },
            }),
          }),
        },
      }),
    ]);
    await setModelReplies([callReply("evalOauth_issues")]);
    const { turnId } = await harness.send({ text: "List my issues." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [`auth:plugin:eval-oauth:${ACTOR.userId}`],
    });
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(1);
    await expect(toolResults()).resolves.toEqual([
      expect.objectContaining({
        toolName: "evalOauth_issues",
        content: [
          {
            type: "text",
            text: "Eval OAuth needs the person to sign in. The runtime sent them a private sign-in link. The Turn waits until they sign in. If the person writes again before they sign in and does not drop the request, call this tool again to keep waiting. After they sign in, call this tool again and answer their newest request.",
          },
        ],
      }),
    ]);
  });
});
