// Cache warming: the end of a person's Turn starts an idle period, which the
// next Turn's first request ends, on both engines.
import { describe, expect, it } from "vitest";
import { KEY_PREFIX } from "@/chat/cache-warming/request";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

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
});
