// The names of the people that a request mentions, in its Turn context, on
// each engine.
import { describe, expect, it } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";

describe.each(ENGINES)(
  "Mentioned people on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("model-prompt:mentioned-people", () => {
      it("names each mentioned person that Junior knows, and leaves out the rest", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply("Hi.", "Asked.");
        // The Slack Turn stores the Identity of the Slack user.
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
  },
);
