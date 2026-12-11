import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import * as z from "zod";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { AssistantMessage, Context } from "@earendil-works/pi-ai/compat";
import { createCacheWarmingRecorder } from "@/chat/cache-warming/recorder";
import { runCacheWarmup } from "@/chat/cache-warming/warmup";
import { type AppContext } from "@/app/context";
import {
  defineJuniorPlugins,
  pluginCatalogConfigFromPluginSet,
  pluginRuntimeRegistrationsFromPluginSet,
} from "@/plugins";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import type { PromptMode } from "@/chat/system-prompt-rules";
import {
  createTestAppContext,
  useAppContext,
} from "../../fixtures/app-context";
import {
  scheduledWarmup,
  toolListOf,
  type QueuedApp,
} from "../../fixtures/cache-warming-idle";
import { useInProcessQueue } from "../../fixtures/in-process-queue";
import { mockTitleModel } from "../../fixtures/title-model";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

// The deployments share one Redis, as they do in production.
const REDIS_STATE = { adapter: "redis" } as const;
const testApp = useAppContext({ options: { state: REDIS_STATE } });
// The deployments send their cache warming messages to this queue.
const queue = useInProcessQueue();

const MINUTE = 60_000;
const conversationId = "local:test:cache-warming-definitions";
const newConversationId = "local:test:cache-warming-definitions-new";
const oldConversationId = "local:test:cache-warming-definitions-old";
const model = resolveGatewayModel("anthropic/claude-opus-5.5");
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

const definitionsKey = { platform: "local", toolList: "shared" } as const;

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

// Start one deployment with these plugins.
function deploy(
  deploymentId: string,
  plugins: ReturnType<typeof defineJuniorPlugin>[],
): QueuedApp {
  const pluginSet = defineJuniorPlugins(plugins);
  const context = createTestAppContext({
    options: { deployment: { id: deploymentId }, state: REDIS_STATE },
    plugins: pluginRuntimeRegistrationsFromPluginSet(pluginSet),
    pluginConfig: pluginCatalogConfigFromPluginSet(pluginSet),
  });
  return { ...context, queue: queue() };
}

// Run one Turn that ends with a final response, like one agent run does.
async function endTurn(
  app: AppContext,
  userActor: boolean,
  id = conversationId,
  turnContext = context,
  mode: PromptMode = "conversation",
) {
  const recorder = createCacheWarmingRecorder(
    app,
    id,
    { userActor, idleNeedsPendingWork: false, engine: "main" },
    {
      ...definitionsKey,
      toolList: toolListOf(mode),
    },
  );
  void recorder.wrap((() => undefined) as never)(model, turnContext, {});
  await recorder.record(finalReply);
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
  });

  // A deploy: `dpl_old` ends a Turn, then `dpl_new`, with `newPlugins`, ends
  // one in another Conversation. Then a late Turn of `dpl_old` starts an idle
  // period, and its warmup runs on `dpl_old`. Nobody comes back.
  async function warmOldIdlePeriod(
    newPlugins: ReturnType<typeof defineJuniorPlugin>[],
  ) {
    const state = testApp().state;
    for (let i = 0; i < 20; i++) {
      await state.appendToList(
        "junior:cache_warming:gaps:user:1:none",
        8 * MINUTE,
      );
    }
    const oldPlugins = [lookupPlugin("Look up a record.")];
    vi.useFakeTimers({ toFake: ["Date"] });
    let app: QueuedApp;
    try {
      const warmupRequests: unknown[] = [];
      mockTitleModel("", {
        onRequest: (request) => warmupRequests.push(request),
      });
      app = deploy("dpl_old", oldPlugins);
      await endTurn(app, true, oldConversationId);
      vi.advanceTimersByTime(MINUTE);
      app = deploy("dpl_new", newPlugins);
      await endTurn(app, true, newConversationId);
      vi.advanceTimersByTime(MINUTE);
      app = deploy("dpl_old", oldPlugins);
      await endTurn(app, true, conversationId);
      const warmup = scheduledWarmup(app);
      await runCacheWarmup(app, warmup);
      const snapshot = await state.get(
        `junior:cache_warming:snapshot:${conversationId}:${warmup.generation}`,
      );
      return { warmupRequests, snapshot };
    } finally {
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

  it("keeps warming an old deployment's idle period when a newer deployment has the same fingerprint", async () => {
    const { warmupRequests } = await warmOldIdlePeriod([
      lookupPlugin("Look up a record."),
    ]);

    expect(warmupRequests).toHaveLength(1);
  });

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
    let app: QueuedApp;
    try {
      const warmupRequests: unknown[] = [];
      mockTitleModel("", {
        onRequest: (request) => warmupRequests.push(request),
      });
      // Both deployments start an idle period every day for a week: the
      // TTL of the records that each one wrote on its first day.
      for (let day = 0; day < 7; day++) {
        app = deploy("dpl_old", oldPlugins);
        await endTurn(app, true, oldConversationId);
        vi.advanceTimersByTime(60 * MINUTE);
        app = deploy("dpl_new", newPlugins);
        await endTurn(app, true, newConversationId);
        vi.advanceTimersByTime(23 * 60 * MINUTE);
      }
      app = deploy("dpl_new", newPlugins);
      await endTurn(app, true, conversationId);
      const warmup = scheduledWarmup(app);
      // A late Turn of `dpl_old` starts an idle period.
      vi.advanceTimersByTime(MINUTE);
      app = deploy("dpl_old", oldPlugins);
      await endTurn(app, true, oldConversationId);
      app = deploy("dpl_new", newPlugins);
      await runCacheWarmup(app, warmup);

      expect(warmupRequests).toHaveLength(1);
    } finally {
      await state.delete("junior:cache_warming:gaps:user:1:none");
      await state.delete("junior:cache_warming:breaker:anthropic:outcomes");
    }
  });
});
