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
import { TURN_LIMIT_WRAP_UP_MESSAGE } from "@/chat/services/turn-limit";
import { turnToolCallCount } from "@/turn-steps/limits";
import { setModelReplies } from "../fixtures/ai-emulator";
import { useConfig } from "../fixtures/config";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { createAssistantMessage } from "../fixtures/model-stream";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { resetTestEnv } from "../fixtures/stub-env";
import {
  ACTOR,
  createTurnHarness,
  hostTurnTools,
  type TurnHarness,
} from "../fixtures/turn-harness";
import { resetSlackApiMockState } from "../msw/handlers/slack-api";
import { useAppContext } from "../fixtures/app-context";
import { createTestApp } from "../fixtures/test-app";

useAppContext();

// Main's Code Mode on a core Turn: the `codemode` tool and its script tools,
// whose calls take the step's own path, through the host's tools. Only Slack
// and the models are fakes.

const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;

let harness: TurnHarness;

async function startHarness(
  plugins: PluginRegistration[] = [],
  configure: (app: AppContext) => AppContext = (app) => app,
) {
  const { context } = await createTestApp({
    plugins: defineJuniorPlugins(plugins),
  });
  const app = configure(context);
  harness = await createTurnHarness(app, { tools: hostTurnTools(app) });
  onTestFinished(() => harness.close());
}

function script(code: string, id = "call-script") {
  return createAssistantMessage({
    type: "toolCalls",
    calls: [{ name: "codemode", arguments: { code }, id }],
  });
}

const done = createAssistantMessage({ type: "text", text: "Done." });

async function toolResults() {
  return (await harness.history()).filter(
    (message) => message.role === "toolResult",
  );
}

// A plugin with a read-only tool that gives back its input, with a nudge
// after each call, and a tool that posts, which Guardian reviews.
const scriptPlugin = defineJuniorPlugin({
  manifest: {
    name: "scripted",
    displayName: "Scripted",
    description: "Code Mode test tools",
  },
  hooks: {
    tools: () => ({
      echo: definePluginTool({
        exposure: "direct",
        annotations: READ_ONLY,
        outputSchema: pluginToolOutputSchema,
        description: "Give back the input.",
        inputSchema: z.object({ text: z.string() }),
        execute: (input) => ({ echoed: input.text }),
      }),
      post: definePluginTool({
        exposure: "direct",
        annotations: { ...READ_ONLY, readOnlyHint: false },
        outputSchema: pluginToolOutputSchema,
        description: "Post to a channel.",
        inputSchema: z.object({ channel: z.string() }),
        execute: (input) => ({ posted: input.channel }),
      }),
    }),
    afterToolExecute({ decision, tool }) {
      if (tool.name === "scripted_echo") decision.nudge("Echo checked.");
    },
  },
});

describe("Code Mode on a core Turn", () => {
  beforeEach(() => {
    resetSlackApiMockState();
  });

  afterEach(() => resetTestEnv());

  it("lists the script tools and runs a script's calls through the step's tools and hooks", async () => {
    await startHarness([scriptPlugin]);
    await setModelReplies([
      script('return await tools.scripted_echo({ text: "hi" });'),
      done,
    ]);
    const { turnId } = await harness.send({ text: "Echo it in a script." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const history = JSON.stringify(await harness.history());
    expect(history).toContain("<script-tools>");
    expect(history).toContain("scripted_echo");
    // The script reads the tool's own value. The nudge goes to the
    // `codemode` result.
    await expect(toolResults()).resolves.toMatchObject([
      {
        toolName: "codemode",
        isError: false,
        details: {
          ok: true,
          value: { echoed: "hi" },
          calls: [
            {
              id: "call-script/c1",
              toolName: "scripted_echo",
              status: "ok",
              nudges: [{ pluginName: "scripted", message: "Echo checked." }],
            },
          ],
        },
      },
    ]);
  });

  it("refuses a model-only tool in a script", async () => {
    await startHarness();
    await setModelReplies([
      script(
        "try { await tools.noReply({}); } catch (error) { return error.message; }",
      ),
      done,
    ]);
    const { turnId } = await harness.send({ text: "Stay quiet." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const [result] = await toolResults();
    expect(result).toMatchObject({
      toolName: "codemode",
      details: { ok: true, calls: [{ toolName: "noReply", status: "error" }] },
    });
    expect(JSON.stringify(result?.details)).toContain("noReply");
  });

  it("reviews a script's call with its script, and a later review sees the rejection", async () => {
    await startHarness([scriptPlugin]);
    const reviews = mockGuardianModel(["deny", "allow"]);
    await setModelReplies([
      script(
        'try { await tools.scripted_post({ channel: "public" }); } catch (error) { return error.message; }',
      ),
      createAssistantMessage({
        type: "toolCalls",
        calls: [
          {
            name: "scripted_post",
            arguments: { channel: "team" },
            id: "call-post",
          },
        ],
      }),
      done,
    ]);
    const { turnId } = await harness.send({ text: "Post it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    const [scripted, direct] = await toolResults();
    expect(scripted).toMatchObject({
      toolName: "codemode",
      details: {
        calls: [
          {
            toolName: "scripted_post",
            status: "rejected",
            guardianActionRejection: { decision: "deny" },
          },
        ],
      },
    });
    expect(direct).toMatchObject({ toolName: "scripted_post", isError: false });
    expect(reviews).toEqual([
      expect.objectContaining({
        input: { channel: "public" },
        script: expect.objectContaining({
          source: expect.stringContaining("scripted_post"),
        }),
      }),
      expect.objectContaining({
        input: { channel: "team" },
        priorRejectedActions: [
          expect.objectContaining({
            decision: "deny",
            input: { channel: "public" },
          }),
        ],
      }),
    ]);
  });

  it("shares the tool-call limit between the codemode calls of one batch", async () => {
    await startHarness([], (app) =>
      useConfig(app, { limits: { maxToolCallsPerTurn: 4 } }),
    );
    const time = 'await tools.systemTime({ timezone: "UTC" });';
    await setModelReplies([
      createAssistantMessage({
        type: "toolCalls",
        calls: [
          { name: "codemode", arguments: { code: time }, id: "first" },
          { name: "codemode", arguments: { code: time + time }, id: "second" },
        ],
      }),
      done,
    ]);
    const { turnId } = await harness.send({ text: "What time is it?" });

    await harness.runUntilIdle();

    // Both codemode calls and the first script's call fit the limit of 4,
    // so the second script's second call gets the wrap-up message.
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(toolResults()).resolves.toMatchObject([
      { toolCallId: "first", details: { calls: [{ status: "ok" }] } },
      {
        toolCallId: "second",
        details: {
          calls: [
            { status: "ok" },
            { status: "error", error: TURN_LIMIT_WRAP_UP_MESSAGE },
          ],
        },
      },
    ]);
  });

  it("does not charge a script's redirects to the Turn's tool-call limit", async () => {
    await startHarness([], (app) =>
      useConfig(app, { limits: { maxToolCallsPerTurn: 2 } }),
    );
    const redirect = "try { await tools.noReply({}); } catch {}";
    await setModelReplies([
      script(redirect + redirect + redirect),
      createAssistantMessage({
        type: "toolCalls",
        calls: [
          { name: "systemTime", arguments: { timezone: "UTC" }, id: "time" },
        ],
      }),
      done,
    ]);
    const { turnId } = await harness.send({ text: "What time is it?" });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "completed",
    });
    await expect(toolResults()).resolves.toMatchObject([
      { toolName: "codemode", details: { turnToolCalls: 0 } },
      { toolCallId: "time", isError: false },
    ]);
  });

  it("fails the Turn when Guardian cannot review a script's call", async () => {
    await startHarness([scriptPlugin]);
    mockGuardianModel(["unavailable"]);
    await setModelReplies([
      script(
        'try { await tools.scripted_post({ channel: "public" }); } catch {} return "posted";',
      ),
      done,
    ]);
    const { turnId } = await harness.send({ text: "Post it." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
      failureCode: "step_failed",
      failureReason: "action_review_unavailable",
    });
  });

  it("counts a script's calls toward the Turn's tool-call limit", async () => {
    await startHarness([], (app) =>
      useConfig(app, { limits: { maxToolCallsPerTurn: 2 } }),
    );
    await setModelReplies([
      script(
        'await tools.systemTime({ timezone: "UTC" }); await tools.systemTime({ timezone: "UTC" }); return "ran";',
      ),
      createAssistantMessage({
        type: "toolCalls",
        calls: [
          { name: "systemTime", arguments: { timezone: "UTC" }, id: "late" },
        ],
      }),
    ]);
    const { turnId } = await harness.send({ text: "What time is it?" });

    await harness.runUntilIdle();

    // The codemode call and the first script call fit the limit. The second
    // script call gets the wrap-up message, so a later batch fails the Turn.
    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "failed",
    });
    await expect(toolResults()).resolves.toMatchObject([
      {
        toolName: "codemode",
        details: {
          calls: [
            { toolName: "systemTime", status: "ok" },
            {
              toolName: "systemTime",
              status: "error",
              error: TURN_LIMIT_WRAP_UP_MESSAGE,
            },
          ],
        },
      },
    ]);
  });

  it("stops a script whose call needs a sign-in, and the Turn waits with its calls counted", async () => {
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
    await setModelReplies([
      script(
        'await tools.systemTime({ timezone: "UTC" }); await tools.evalOauth_issues({}); return "listed";',
      ),
    ]);
    const { turnId } = await harness.send({ text: "List my issues." });

    await harness.runUntilIdle();

    await expect(harness.turn(turnId)).resolves.toMatchObject({
      state: "waiting",
      waitReasons: [`auth:plugin:eval-oauth:${ACTOR.userId}`],
    });
    expect(slackApiOutbox.authorizationLinks(ACTOR.userId)).toHaveLength(1);
    await expect(toolResults()).resolves.toEqual([
      expect.objectContaining({
        toolName: "codemode",
        content: [
          {
            type: "text",
            text: "Eval OAuth needs the person to sign in. The runtime sent them a private sign-in link. The Turn waits until they sign in.",
          },
        ],
        details: expect.objectContaining({ turnToolCalls: 2 }),
      }),
    ]);
    // The step after the sign-in counts from history: the codemode call and
    // both script calls.
    await expect(
      turnToolCallCount({ executor: harness.engineCtx.executor }, turnId),
    ).resolves.toBe(3);
  });
});
