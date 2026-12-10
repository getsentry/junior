// The blocks of the model's prompt that both engines build with main's
// prompt code: the system prompt's sections and the Turn context's
// `<disabled-tools>`.
import { describe, expect, it } from "vitest";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { messageTexts, heldReply } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const GUIDANCE = "Answer deploy questions with the deploy id first.";
const MEMORY_WRITES =
  "- `memory_createMemory`, `memory_archiveMemory`, `memory_restoreMemory`: Only a person&apos;s message in a public Conversation can write memory.";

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

const disabledToolsBlocks = (texts: string[]) =>
  texts.flatMap(
    (text) => text.match(/<disabled-tools>[\s\S]*?<\/disabled-tools>/g) ?? [],
  );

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

  describe("model-prompt:disabled-tools-block", () => {
    it("names the tools that cannot run, grouped by reason, on a new prompt only", async () => {
      const fixture = await createEngineFixture({ engine });
      const step = heldReply({
        text: "",
        toolCalls: [{ name: "systemTime", arguments: {} }],
      });
      fixture.model.reply(step, "Done.");

      await fixture.directMessage({ text: "check the deploy", ts: THREAD_TS });
      await step.requested;
      step.release();
      await fixture.drain();

      const [first, second] = fixture.model.agentPrompts();
      const blocks = disabledToolsBlocks(messageTexts(first!));
      expect(blocks).toHaveLength(1);
      expect(blocks[0]).toContain(MEMORY_WRITES);
      // The Turn's next step keeps that prompt and adds no second block.
      expect(disabledToolsBlocks(messageTexts(second!))).toEqual(blocks);
    });
  });
});
