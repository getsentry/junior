import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai/compat";
import type { CacheWarmupMessage } from "@/chat/cache-warming/queue";
import { type AppContext } from "@/app/context";
import { defineJuniorPlugins } from "@/plugins";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type { PromptMode } from "@/chat/system-prompt-rules";
import { useAppContext } from "../../fixtures/app-context";
import { createTestApp } from "../../fixtures/test-app";
import { mockTitleModel } from "../../fixtures/title-model";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

// Deployments load their config from env, and they share one Redis.
beforeEach(() => {
  vi.stubEnv("JUNIOR_STATE_ADAPTER", "redis");
});
const testApp = useAppContext({ options: {} });

const mocks = vi.hoisted(() => ({
  sendCacheWarmup: vi.fn(
    async (_app: unknown, _message: unknown, _delayMs: number) => {},
  ),
}));

vi.mock("@/chat/cache-warming/queue", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/chat/cache-warming/queue")>()),
  sendCacheWarmup: mocks.sendCacheWarmup,
}));

const { createCacheWarmingRecorder } =
  await import("@/chat/cache-warming/recorder");
const { runCacheWarmup } = await import("@/chat/cache-warming/warmup");

const MINUTE = 60_000;
const conversationId = "local:test:cache-warming-definitions";
const newConversationId = "local:test:cache-warming-definitions-new";
const oldConversationId = "local:test:cache-warming-definitions-old";
const model = resolveGatewayModel("anthropic/claude-opus-5.5");
// A model that takes no tool changes after the history, so a changed tool
// changes its cached prefix.
const toolsInPrefixModel = resolveGatewayModel("openai/gpt-6-luna");
const context: Context = {
  systemPrompt: "Answer the person.",
  messages: [{ role: "user", content: "Hi.", timestamp: 1 }],
};
const finalReply: AssistantMessage = {
  role: "assistant",
  content: [{ type: "text", text: "Done." }],
  api: "anthropic-messages",
  provider: "vercel-ai-gateway",
  model: model.id,
  usage: {
    input: 10,
    output: 10,
    cacheRead: 60_000,
    cacheWrite: 0,
    totalTokens: 60_020,
    cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
  },
  stopReason: "stop",
  timestamp: 1,
};

const definitionsKey = { platform: "local", mode: "conversation" } as const;

// A test plugin with one static tool, whose description a deploy can change.
function lookupPlugin(description: string) {
  return defineJuniorPlugin({
    manifest: {
      name: "lookup",
      displayName: "Lookup",
      description: "Cache warming fingerprint test plugin",
    },
    hooks: {
      tools: () => ({
        record: definePluginTool({
          annotations: {
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
            readOnlyHint: true,
          },
          description,
          inputSchema: z.object({}),
          outputSchema: pluginToolOutputSchema,
          execute: async () => ({}),
        }),
      }),
    },
  });
}

// A test plugin that only configures an MCP provider.
const trackerMcpPlugin = defineJuniorPlugin({
  manifest: {
    name: "tracker",
    displayName: "Tracker",
    description: "Issue tracking for project work",
    mcp: { transport: "http", url: "https://mcp.tracker.example/mcp" },
  },
});

// The apps that the current test deployed.
const deployments: AppContext[] = [];

// Start the app as one deployment with these plugins. Deployments share one
// Redis, as they do in production.
async function deploy(
  deploymentId: string,
  plugins: ReturnType<typeof defineJuniorPlugin>[],
) {
  vi.stubEnv("VERCEL_DEPLOYMENT_ID", deploymentId);
  const { context } = await createTestApp({
    dashboard: { disabled: true },
    plugins: defineJuniorPlugins(plugins),
  });
  deployments.push(context);
  return context;
}

// Run one Turn that ends with a final response, like one agent run does.
async function endTurn(
  app: AppContext,
  userActor: boolean,
  id = conversationId,
  turnContext = context,
  mode: PromptMode = definitionsKey.mode,
  turnModel = model,
) {
  const recorder = createCacheWarmingRecorder(
    app,
    id,
    { userActor, idleNeedsPendingWork: false },
    {
      ...definitionsKey,
      mode,
    },
  );
  void recorder.wrap((() => undefined) as never)(turnModel, turnContext, {});
  await recorder.record({ ...finalReply, model: turnModel.id });
}

type WarmupMessage = Extract<CacheWarmupMessage, { kind: "warmup" }>;

function scheduledWarmup(): WarmupMessage {
  const message = mocks.sendCacheWarmup.mock.calls
    .map(([, sent]) => sent as CacheWarmupMessage)
    .reverse()
    .find((sent): sent is WarmupMessage => sent.kind === "warmup");
  if (!message) throw new Error("No warmup was scheduled.");
  return message;
}

describe("cache warming definitions", () => {
  afterEach(async () => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    for (const id of [conversationId, newConversationId, oldConversationId]) {
      await testApp().state.delete(`junior:cache_warming:conversation:${id}`);
    }
    for (const key of [
      "defs:first_seen:dpl_old",
      "defs:first_seen:dpl_new",
      "defs:fingerprint:local:conversation",
    ]) {
      await testApp().state.delete(`junior:cache_warming:${key}`);
    }
    await Promise.all(deployments.splice(0).map((app) => app.close()));
  });

  // A deploy: `dpl_old` ends a Turn, then `dpl_new`, with `newPlugins`, ends
  // one in another Conversation. Then a late Turn of `dpl_old` starts an idle
  // period, and its warmup runs on `dpl_old`. Nobody comes back.
  async function warmOldIdlePeriod(
    newPlugins: ReturnType<typeof defineJuniorPlugin>[],
    turnModel = toolsInPrefixModel,
  ) {
    const state = testApp().state;
    // Gaps longer than the cache TTL of the model, so a warmup pays off.
    const gapMs = turnModel === model ? 8 * MINUTE : 40 * MINUTE;
    for (let i = 0; i < 20; i++) {
      await state.appendToList("junior:cache_warming:gaps:user:1:none", gapMs);
    }
    const oldPlugins = [lookupPlugin("Look up a record.")];
    vi.useFakeTimers({ toFake: ["Date"] });
    mocks.sendCacheWarmup.mockClear();
    let app: AppContext;
    try {
      const warmupRequests: unknown[] = [];
      mockTitleModel("", {
        onRequest: (request) => warmupRequests.push(request),
      });
      app = await deploy("dpl_old", oldPlugins);
      await endTurn(app, true, oldConversationId);
      vi.advanceTimersByTime(MINUTE);
      app = await deploy("dpl_new", newPlugins);
      await endTurn(app, true, newConversationId);
      vi.advanceTimersByTime(MINUTE);
      app = await deploy("dpl_old", oldPlugins);
      await endTurn(
        app,
        true,
        conversationId,
        context,
        definitionsKey.mode,
        turnModel,
      );
      const warmup = scheduledWarmup();
      await runCacheWarmup(app, warmup);
      const snapshot = await state.get(
        `junior:cache_warming:snapshot:${conversationId}:${warmup.generation}`,
      );
      return { warmupRequests, snapshot };
    } finally {
      vi.unstubAllEnvs();
      await state.delete("junior:cache_warming:gaps:user:1:none");
      await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
    }
  }

  it.each([
    {
      name: "a static tool definition",
      newPlugins: [lookupPlugin("Look up a record, then cite it.")],
    },
    {
      name: "the configured MCP providers",
      newPlugins: [lookupPlugin("Look up a record."), trackerMcpPlugin],
    },
  ])(
    "stops an old deployment's idle period at once when a newer deployment changed $name",
    async ({ newPlugins }) => {
      const { warmupRequests, snapshot } = await warmOldIdlePeriod(newPlugins);

      expect(warmupRequests).toEqual([]);
      expect(snapshot).toBeNull();
    },
  );

  it("keeps warming an old deployment's idle period when a newer deployment changed a tool that the model takes after the history", async () => {
    const { warmupRequests } = await warmOldIdlePeriod(
      [lookupPlugin("Look up a record, then cite it.")],
      model,
    );

    expect(warmupRequests).toHaveLength(1);
  });

  it.each([model, toolsInPrefixModel])(
    "keeps warming an old deployment's idle period when a newer deployment has the same fingerprint, on $id",
    async (turnModel) => {
      const { warmupRequests } = await warmOldIdlePeriod(
        [lookupPlugin("Look up a record.")],
        turnModel,
      );

      expect(warmupRequests).toHaveLength(1);
    },
  );

  it("keeps warming the newer deployment's idle period after both deployments run for longer than the record TTL", async () => {
    const state = testApp().state;
    for (let i = 0; i < 20; i++) {
      await state.appendToList(
        "junior:cache_warming:gaps:user:1:none",
        8 * MINUTE,
      );
    }
    const oldPlugins = [lookupPlugin("Look up a record.")];
    const newPlugins = [lookupPlugin("Look up a record, then cite it.")];
    vi.useFakeTimers({ toFake: ["Date"] });
    let app: AppContext;
    try {
      const warmupRequests: unknown[] = [];
      mockTitleModel("", {
        onRequest: (request) => warmupRequests.push(request),
      });
      // Both deployments start an idle period every day for a week: the
      // TTL of the records that each one wrote on its first day.
      for (let day = 0; day < 7; day++) {
        app = await deploy("dpl_old", oldPlugins);
        await endTurn(app, true, oldConversationId);
        vi.advanceTimersByTime(60 * MINUTE);
        app = await deploy("dpl_new", newPlugins);
        await endTurn(app, true, newConversationId);
        vi.advanceTimersByTime(23 * 60 * MINUTE);
      }
      app = await deploy("dpl_new", newPlugins);
      mocks.sendCacheWarmup.mockClear();
      await endTurn(app, true, conversationId);
      const warmup = scheduledWarmup();
      // A late Turn of `dpl_old` starts an idle period.
      vi.advanceTimersByTime(MINUTE);
      app = await deploy("dpl_old", oldPlugins);
      await endTurn(app, true, oldConversationId);
      app = await deploy("dpl_new", newPlugins);
      await runCacheWarmup(app, warmup);

      expect(warmupRequests).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
      await state.delete("junior:cache_warming:gaps:user:1:none");
      await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
    }
  });
});
