// A reply that Slack refused stays out of later prompts, as main never
// records a reply that it did not post.
import { describe, expect, it } from "vitest";
import { queueSlackApiError } from "../../msw/handlers/slack-api";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000500";
const FOLLOW_UP_TS = "1712345.000600";

describe.each(ENGINES)("Refused reply on %s", { timeout: 60_000 }, (engine) => {
  describe("delivery:failure-delivery-rejected-fails-turn", () => {
    it("leaves a reply that Slack refused out of the next prompt", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        "The code is 7392.",
        "I haven't told you a code yet.",
      );
      queueSlackApiError("chat.postMessage", { error: "channel_not_found" });
      await fixture.mention({ text: "what's the code?", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "did you tell me the code?",
        ts: FOLLOW_UP_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(2);
      const next = JSON.stringify(prompts[1]!.messages);
      expect(next).toContain("did you tell me the code?");
      expect(next).not.toContain("7392");
    });
  });
});
