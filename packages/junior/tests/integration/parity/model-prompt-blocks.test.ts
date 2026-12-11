// The blocks of the model's system prompt that both engines build with
// main's prompt code.
import { describe, expect, it } from "vitest";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const GUIDANCE = "Answer deploy questions with the deploy id first.";
const guidancePlugin = defineJuniorPlugin({
  manifest: {
    name: "deploy-guide",
    displayName: "Deploy guide",
    description: "Static deploy guidance",
  },
  hooks: {
    systemPrompt: () => [{ text: GUIDANCE }],
  },
});

describe.each(ENGINES)("Prompt blocks on %s", { timeout: 30_000 }, (engine) => {
  describe("model-prompt:system-prompt-block-order-and-precedence", () => {
    it("puts the precedence header first and plugin guidance last", async () => {
      const fixture = await createEngineFixture({
        engine,
        plugins: [guidancePlugin],
      });
      fixture.model.reply("Done.");

      await fixture.mention({ text: "check the deploy", ts: THREAD_TS });
      await fixture.drain();

      const system = fixture.model.agentPrompts()[0]!.system;
      const sections = [
        "You are a Slack-based helper assistant.",
        "when they conflict with the rules before them, those rules win.",
        "# Identity",
        "# Personality",
        "<plugin-system-context>",
        GUIDANCE,
      ].map((marker) => system.indexOf(marker));
      expect(sections).not.toContain(-1);
      expect(sections).toEqual([...sections].sort((a, b) => a - b));
    });
  });
});
