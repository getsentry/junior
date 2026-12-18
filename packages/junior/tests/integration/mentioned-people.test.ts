import { describe, expect, it } from "vitest";
import { messageTexts } from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";

describe("Mentioned people", { timeout: 60_000 }, () => {
  describe("model-prompt:mentioned-people", () => {
    it("names each mentioned person that Junior knows, and leaves out the rest", async () => {
      const fixture = await createEngineFixture();
      fixture.model.reply("Hi.", "Asked.");
      await fixture.mention({ text: "hi", ts: "1712345.000100" });
      await fixture.drain();

      await fixture.webMessage({
        text: `Ask <@${TEST_USER_ID}> and <@U0NOBODY> to review it.`,
      });
      await fixture.drain();

      const context = messageTexts(fixture.model.agentPrompts().at(-1)!)
        .filter((text) => text.startsWith("<runtime-turn-context>"))
        .join("\n");
      expect(context).toContain("The people that this request mentions:");
      expect(context).toContain(`- &lt;@${TEST_USER_ID}&gt;: Test User`);
      expect(context).not.toContain("U0NOBODY");
    });
  });
});
