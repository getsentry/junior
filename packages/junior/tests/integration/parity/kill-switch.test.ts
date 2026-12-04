// The conversation work kill switch on each engine: with it off, a wake is
// acknowledged and no Turn runs.
import { afterEach, describe, expect, it, vi } from "vitest";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";

describe.each(ENGINES)("Kill switch on %s", { timeout: 60_000 }, (engine) => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  describe("turn-lifecycle:kill-switch", () => {
    it("runs no Turn while conversation work is off", async () => {
      vi.stubEnv("JUNIOR_CONVERSATION_WORK_ENABLED", "false");
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Hello.");

      await fixture.mention({ text: "hi", ts: THREAD_TS });
      await fixture.drain();

      expect({
        posts: fixture.slackPosts(THREAD_TS),
        prompts: fixture.model.agentPrompts().length,
      }).toEqual({ posts: [], prompts: 0 });
    });
  });
});
