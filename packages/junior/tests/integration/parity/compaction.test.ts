import { describe, expect, it, vi } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  slackConversationId,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const CONVERSATION_ID = slackConversationId(THREAD_TS);
const CONTEXT_WINDOW_TOKENS = 40_000;
const FIRST_ASK = "find the deploy checksum";
const NEXT_ASK = "compare it with build 7421";
const SUMMARY = "The person asked for the deploy checksum of build 7420.";
const SUMMARY_ASK = "Write a summary of the conversation so far.";
const ANSWER = "Build 7421 has the same checksum.";

// A first reply of 160k characters: over the 40k token window on either
// engine's estimate, and under the agent model's output limit.
const LONG_REPLY = "deploy log line\n".repeat(10_000);

describe.each(ENGINES)("Compaction on %s", { timeout: 60_000 }, (engine) => {
  describe("model-prompt:blocking-compaction-at-turn-start", () => {
    it("summarizes a Turn's oversized history before its first request, and keeps the earlier ask", async () => {
      vi.stubEnv(
        "AI_MODEL_CONTEXT_WINDOW_TOKENS",
        String(CONTEXT_WINDOW_TOKENS),
      );
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(LONG_REPLY, `<summary>${SUMMARY}</summary>`, ANSWER);

      await fixture.mention({ text: FIRST_ASK, ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: NEXT_ASK,
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(prompts).toHaveLength(3);
      expect(messageTexts(prompts[1]!).at(-1)).toContain(SUMMARY_ASK);
      const texts = messageTexts(prompts[2]!);
      const at = (text: string) =>
        texts.findIndex((message) => message.includes(text));
      expect(at(FIRST_ASK)).toBeGreaterThanOrEqual(0);
      expect(at(FIRST_ASK)).toBeLessThan(at(SUMMARY));
      expect(at(SUMMARY)).toBeLessThan(at(NEXT_ASK));
      expect(at("deploy log line")).toBe(-1);
      expect(fixture.slackPosts(THREAD_TS)).toContain(ANSWER);
      expect(
        (await fixture.events(CONVERSATION_ID)).filter(
          (event) => event.type === "compaction",
        ),
      ).toHaveLength(1);
    });
  });
});
