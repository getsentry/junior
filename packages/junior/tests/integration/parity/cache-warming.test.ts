// Cache warming: the end of a person's Turn starts an idle period, which the
// next Turn's first request ends, and a long tool records its wait, on both
// engines.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { installTestClock } from "@sentry/junior-testing/clock";
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { KEY_PREFIX } from "@/chat/cache-warming/request";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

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

// The cache state that main's recorder keeps for the Conversation
// (chat/cache-warming/warmup.ts:recordModelCall).
async function cacheState(fixture: Fixture) {
  await fixture.state.connect();
  return await fixture.state.get<{
    endedTurns: number;
    idle: { generation: string; sinceMs: number };
  }>(`${KEY_PREFIX}:conversation:${fixture.conversationId(THREAD_TS)}`);
}

describe.each(ENGINES)("cache warming on %s", { timeout: 60_000 }, (engine) => {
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
  });
});
