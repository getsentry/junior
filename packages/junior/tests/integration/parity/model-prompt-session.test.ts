// The AI Gateway session of the model's requests: one per Conversation, so
// its requests share prompt-cache affinity.
import { describe, expect, it } from "vitest";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const LATER_TS = "1712345.000200";
const OTHER_THREAD_TS = "1712345.000300";

describe.each(ENGINES)("Model session on %s", { timeout: 30_000 }, (engine) => {
  describe("model-prompt:session-affinity", () => {
    it("sends every model request of a Conversation in its own session", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        { text: "", toolCalls: [{ name: "systemTime", arguments: {} }] },
        "The deploy is fine.",
        "The logs are fine.",
        "The other deploy is fine.",
      );

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "and the logs",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();
      await fixture.mention({
        text: "check the other one",
        ts: OTHER_THREAD_TS,
      });
      await fixture.drain();

      const thread = fixture.conversationId(THREAD_TS);
      expect(fixture.model.agentSessions()).toEqual([
        thread,
        thread,
        thread,
        fixture.conversationId(OTHER_THREAD_TS),
      ]);
    });
  });
});
