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
import { createApp, defineJuniorPlugins } from "@/app";
import { getSqlExecutor } from "@/chat/db";
import { juniorTodos } from "@/db/schema";
import { setModelReplies } from "../fixtures/ai-emulator";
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

// The plugin tools of a core Turn, as the app builds them: main's direct
// plugin tools, the plugin hooks around every call, and a plugin tool's
// sign-in through the host's gate. Only Slack and the model are fakes.

const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;

let harness: TurnHarness;

async function startHarness(plugins: PluginRegistration[] = []) {
  await createApp({ plugins: defineJuniorPlugins(plugins) });
  harness = await createTurnHarness({ tools: hostTurnTools() });
  onTestFinished(() => harness.close());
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
        approvalMode: "approve",
        exposure: "direct",
        annotations: READ_ONLY,
        outputSchema: pluginToolOutputSchema,
        description: "Give back the input.",
        inputSchema: z.object({ text: z.string() }),
        execute: (input) => ({ input }),
      }),
      post: definePluginTool({
        approvalMode: "review",
        exposure: "direct",
        annotations: { ...READ_ONLY, readOnlyHint: false },
        outputSchema: pluginToolOutputSchema,
        description: "Post to a channel.",
        inputSchema: z.object({ channel: z.string() }),
        execute: (input) => ({ input }),
      }),
      hidden: definePluginTool({
        approvalMode: "approve",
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

describe("the plugin tools of a core Turn", () => {
  beforeEach(() => {
    resetSlackApiMockState();
  });

  afterEach(() => resetTestEnv());

  it("runs main's direct To-do tool after review, and it saves the To-do", async () => {
    await startHarness();
    const reviews = mockGuardianModel(["allow"]);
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
    const todos = await getSqlExecutor()
      .db()
      .select({ title: juniorTodos.title })
      .from(juniorTodos)
      .where(eq(juniorTodos.conversationId, harness.conversationId));
    expect(todos).toEqual([{ title: "Ship the fix" }]);
    expect(reviews).toHaveLength(1);
  });

  it("runs plugin hooks around each call, and gives no deferred plugin tool", async () => {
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
    expect(hidden).toMatchObject({ toolName: "hooks_hidden", isError: true });
    expect(JSON.stringify(hidden?.content)).toContain("hooks_hidden");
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
      expect.objectContaining({ input: { channel: "private" } }),
    ]);
    await expect(toolResults()).resolves.toMatchObject([
      {
        toolName: "hooks_post",
        isError: false,
        details: { input: { channel: "private" } },
      },
    ]);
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
              approvalMode: "approve",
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
            text: "Eval OAuth needs the person to sign in. The runtime sent them a private sign-in link. The Turn waits until they sign in.",
          },
        ],
      }),
    ]);
  });
});
