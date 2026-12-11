// Cache warming: the end of a person's Turn starts an idle period, which the
// next Turn's first request ends, a long tool records and warms its wait,
// and the kill switch stops it, on both engines.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { installTestClock } from "@sentry/junior-testing/clock";
import { afterEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { WARMUP_MARGIN_MS } from "@/chat/cache-warming/model";
import { KEY_PREFIX } from "@/chat/cache-warming/request";
import { segmentGapsKey } from "@/chat/cache-warming/warmup";
import { providerCacheTtlMs } from "@/chat/pi/prompt-cache-ttl";
import { getAgentBackgroundCompactionMarkTokens } from "@/chat/services/context-budget";
import {
  AGENT_MODEL,
  heldReply,
  messageTexts,
} from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

// Every Conversation's tool waits go in one list
// (chat/cache-warming/tool-wait.ts).
const TOOL_WAIT_GAPS_KEY = `${KEY_PREFIX}:gaps:tool_wait`;

/**
 * A plugin whose `build` tool runs until `finish`, which moves the clock
 * `buildMs` on. `started` resolves when the tool starts.
 */
function buildPlugin(buildMs: number) {
  let start!: () => void;
  const started = new Promise<void>((resolve) => {
    start = resolve;
  });
  let finish!: () => void;
  const finished = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const plugin = defineJuniorPlugin({
    manifest: {
      name: "builder",
      displayName: "Builder",
      description: "Builds",
    },
    hooks: {
      tools: () => ({
        build: definePluginTool({
          exposure: "direct",
          annotations: {
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
            readOnlyHint: true,
          },
          outputSchema: pluginToolOutputSchema,
          description: "Build the project.",
          inputSchema: z.object({}),
          execute: async () => {
            start();
            await finished;
            return { built: true };
          },
        }),
      }),
    },
  });
  return {
    plugin,
    started,
    finish: () => {
      installTestClock().set(Date.now() + buildMs);
      finish();
    },
  };
}

const THREAD_TS = "1712345.000900";
const NEXT_TS = "1712345.001000";
// When the first warmup of an idle period comes due.
const WARMUP_DUE_SECONDS =
  (providerCacheTtlMs(AGENT_MODEL)! - WARMUP_MARGIN_MS) / 1000;

// The cache state that main's recorder keeps for the Conversation
// (chat/cache-warming/warmup.ts:recordModelCall).
async function cacheState(fixture: Fixture) {
  await fixture.state.connect();
  return await fixture.state.get<{
    endedTurns: number;
    idle: { generation: string; sinceMs: number; warm?: unknown };
  }>(`${KEY_PREFIX}:conversation:${fixture.conversationId(THREAD_TS)}`);
}

// 20 earlier waits on `key` that ended after `gapMs`. After 7 minutes, a
// warmup at the first slot is worth it.
async function seedReturns(fixture: Fixture, key: string, gapMs = 420_000) {
  await fixture.state.connect();
  for (let index = 0; index < 20; index++) {
    await fixture.state.appendToList(key, gapMs, {
      maxLength: 100,
      ttlMs: 3_600_000,
    });
  }
}

/**
 * A Turn whose prefix is large enough to warm, after earlier idle periods
 * of its segment that a person ended.
 */
async function warmableTurn(engine: Engine) {
  const fixture = await createEngineFixture({
    engine,
    cachedPrefixTokens: 60_000,
  });
  await seedReturns(fixture, segmentGapsKey("user:1:none"));
  fixture.model.reply("Deploy is green.");
  await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
  await fixture.drain();
  return fixture;
}

describe.each(ENGINES)("cache warming on %s", { timeout: 60_000 }, (engine) => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("model-prompt:idle-cache-warming", () => {
    it("starts an idle period at each Turn's end, from its last request", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Deploy is green.", "Logs are clean.");

      const firstStartedAtMs = Date.now();
      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();
      const first = await cacheState(fixture);
      expect(first).toMatchObject({ endedTurns: 1 });
      expect(first?.idle.sinceMs).toBeGreaterThanOrEqual(firstStartedAtMs);

      const nextStartedAtMs = Date.now();
      await fixture.mention({
        text: "and the logs",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      // The next Turn's request ended the first idle period and started its
      // own.
      const next = await cacheState(fixture);
      expect(next).toMatchObject({ endedTurns: 2 });
      expect(next?.idle.generation).not.toBe(first?.idle.generation);
      expect(next?.idle.sinceMs).toBeGreaterThanOrEqual(nextStartedAtMs);
    });
  });

  describe("model-prompt:cache-warming-kill-switch", () => {
    it("warms the idle period's prefix while warming is on", async () => {
      const fixture = await warmableTurn(engine);
      expect((await cacheState(fixture))?.idle.warm).toBeDefined();

      await fixture.advanceTime(WARMUP_DUE_SECONDS);
      await fixture.drain();

      expect(fixture.model.warmupPrompts()).toHaveLength(1);
      expect(fixture.model.warmupPrompts()[0]!.system).toBe(
        fixture.model.agentPrompts()[0]!.system,
      );
    });

    it("stores nothing and sends no warmup while warming is off", async () => {
      vi.stubEnv("JUNIOR_CACHE_WARMING_ENABLED", "false");
      const fixture = await warmableTurn(engine);

      await fixture.advanceTime(WARMUP_DUE_SECONDS);
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Deploy is green."]);
      expect(await cacheState(fixture)).toBeNull();
      expect(fixture.model.warmupPrompts()).toEqual([]);
    });

    it("drops a warmup that was queued before warming was turned off", async () => {
      const fixture = await warmableTurn(engine);
      fixture.turnOffCacheWarming();

      await fixture.advanceTime(WARMUP_DUE_SECONDS);
      await fixture.drain();

      expect(fixture.model.warmupPrompts()).toEqual([]);
    });
  });

  describe("model-prompt:tool-wait-warming", () => {
    // Records the one wait of a Turn whose `build` call takes `buildMs`.
    async function recordedWaits(buildMs: number) {
      const build = buildPlugin(buildMs);
      const fixture = await createEngineFixture({
        engine,
        plugins: [build.plugin],
      });
      await fixture.state.connect();
      await fixture.state.delete(TOOL_WAIT_GAPS_KEY);
      fixture.model.reply(
        { text: "", toolCalls: [{ name: "builder_build", arguments: {} }] },
        "The build passed.",
      );

      await fixture.mention({ text: "build it", ts: THREAD_TS });
      await build.started;
      build.finish();
      await fixture.drain();

      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The build passed."]);
      const waits = await fixture.state.getList<number>(TOOL_WAIT_GAPS_KEY);
      await fixture.state.delete(TOOL_WAIT_GAPS_KEY);
      return waits;
    }

    it("records the wait of a tool that runs past the cache TTL", async () => {
      const buildMs = 3 * 60_000;
      // One wait, from the request that called the tool to the next one.
      const waits = await recordedWaits(buildMs);
      expect(waits).toHaveLength(1);
      expect(waits[0]).toBeGreaterThanOrEqual(buildMs);
      expect(waits[0]).toBeLessThan(buildMs + 60_000);
    });

    it("records the wait once when the next request runs in a later wake", async () => {
      // The default 12-minute Turn time leaves less than core's 2-minute
      // step budget after the tool, so core's next step runs in a new wake,
      // with a new recorder (src/turn-steps/compat__cache-warming.ts).
      const buildMs = 11 * 60_000;
      const waits = await recordedWaits(buildMs);
      expect(waits).toHaveLength(1);
      expect(waits[0]).toBeGreaterThanOrEqual(buildMs);
      expect(waits[0]).toBeLessThan(buildMs + 60_000);
    });

    it("warms the prefix of a request whose tool still runs when its cache would expire", async () => {
      let fixture!: Fixture;
      let toolRan = false;
      const deploys = defineJuniorPlugin({
        manifest: { name: "deploys", displayName: "Deploys", description: "D" },
        hooks: {
          tools: () => ({
            wait: definePluginTool({
              exposure: "direct",
              annotations: { readOnlyHint: true, openWorldHint: false },
              description: "Wait for the deploy to finish.",
              inputSchema: z.object({}),
              outputSchema: z.object({ finished: z.boolean() }),
              // The deploy finishes only after the warmup.
              execute: async () => {
                toolRan = true;
                await fixture.model.warmedUp();
                return { finished: true };
              },
            }),
          }),
        },
      });
      fixture = await createEngineFixture({
        engine,
        cachedPrefixTokens: 60_000,
        plugins: [deploys],
      });
      await seedReturns(fixture, TOOL_WAIT_GAPS_KEY);
      const waitCall = heldReply({
        text: "",
        toolCalls: [{ name: "deploys_wait", arguments: {} }],
      });
      fixture.model.reply(waitCall, "The deploy finished.");

      await fixture.mention({ text: "wait for the deploy", ts: THREAD_TS });
      await waitCall.requested;
      // The request ends when its warmup is due.
      installTestClock().set(Date.now() + WARMUP_DUE_SECONDS * 1000);
      waitCall.release();
      await fixture.drain();

      expect(toolRan).toBe(true);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["The deploy finished."]);
      const [request] = fixture.model.agentPrompts();
      expect(fixture.model.warmupPrompts()).toEqual([
        expect.objectContaining({
          system: request!.system,
          messages: request!.messages,
        }),
      ]);
    });
  });

  describe("model-prompt:compaction-on-idle", () => {
    const CONTEXT_WINDOW = 100_000;
    const SUMMARY = "The person checked the deploy.";
    const NEXT_ASK = "and the logs";

    /**
     * A Turn whose cached prefix is above the background mark, so a
     * background summary of it is ready when its idle period starts. Earlier
     * idle periods of its segment ended 50 minutes in, so warming until then
     * costs more than a write of the compacted prefix.
     */
    async function idleAboveMark() {
      vi.stubEnv("AI_MODEL_CONTEXT_WINDOW_TOKENS", String(CONTEXT_WINDOW));
      const fixture = await createEngineFixture({
        engine,
        cachedPrefixTokens:
          getAgentBackgroundCompactionMarkTokens(AGENT_MODEL, CONTEXT_WINDOW) +
          1_000,
      });
      await seedReturns(fixture, segmentGapsKey("user:1:none"), 3_000_000);
      fixture.model.reply("Deploy is green.", `<summary>${SUMMARY}</summary>`);
      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();
      const compactions = async () =>
        (await fixture.events(fixture.conversationId(THREAD_TS))).filter(
          (event) => event.type === "compaction",
        );
      return { fixture, compactions };
    }

    it("swaps the ready summary in at a warmup slot instead of warming", async () => {
      const { fixture, compactions } = await idleAboveMark();

      await fixture.advanceTime(WARMUP_DUE_SECONDS);
      await fixture.drain();

      expect(await compactions()).toHaveLength(1);
      expect(fixture.model.warmupPrompts()).toEqual([]);
      // The next Turn reads the summary. Its request is above the mark too,
      // so a background summary can follow it.
      fixture.model.reply("Logs are clean.", `<summary>${SUMMARY}</summary>`);
      await fixture.mention({
        text: NEXT_ASK,
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      const next = fixture.model
        .agentPrompts()
        .find((prompt) => messageTexts(prompt).at(-1)?.includes(NEXT_ASK));
      expect(messageTexts(next!).join("\n")).toContain(SUMMARY);
    });

    it("keeps the History while JUNIOR_IDLE_COMPACTION_ENABLED is false", async () => {
      vi.stubEnv("JUNIOR_IDLE_COMPACTION_ENABLED", "false");
      const { fixture, compactions } = await idleAboveMark();

      await fixture.advanceTime(WARMUP_DUE_SECONDS);
      await fixture.drain();

      expect(await compactions()).toEqual([]);
    });
  });
});
