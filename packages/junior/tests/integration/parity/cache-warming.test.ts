// Cache warming: the end of a person's Turn starts an idle period, which the
// next Turn's first request ends, and the kill switch stops it, on both
// engines.
import { afterEach, describe, expect, it, vi } from "vitest";
import { WARMUP_MARGIN_MS } from "@/chat/cache-warming/model";
import { KEY_PREFIX } from "@/chat/cache-warming/request";
import { segmentGapsKey } from "@/chat/cache-warming/warmup";
import { providerCacheTtlMs } from "@/chat/pi/prompt-cache-ttl";
import { AGENT_MODEL } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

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

/**
 * A Turn whose prefix is large enough to warm, after 20 idle periods of its
 * segment that a person ended 7 minutes in, so its first warmup is worth it.
 */
async function warmableTurn(engine: Engine) {
  const fixture = await createEngineFixture({
    engine,
    cachedPrefixTokens: 60_000,
  });
  await fixture.state.connect();
  for (let index = 0; index < 20; index++) {
    await fixture.state.appendToList(segmentGapsKey("user:1:none"), 420_000, {
      maxLength: 100,
      ttlMs: 3_600_000,
    });
  }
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
});
