// A model refusal, with and without a refusal fallback model.
import { describe, expect, it, vi } from "vitest";
import {
  AGENT_MODEL,
  messageTexts,
  REFUSAL_FALLBACK_MODEL,
} from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const REFUSED = "I can't help with that.";
const ANSWER = "Here is the launch plan.";

describe.each(ENGINES)(
  "Model refusals on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("model-prompt:refusal-fallback-model", () => {
      it("answers on the fallback model, and the next Turn starts on the main model", async () => {
        vi.stubEnv("AI_REFUSAL_FALLBACK_MODEL", REFUSAL_FALLBACK_MODEL);
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({ text: REFUSED, refusal: true }, ANSWER, "Noted.");

        await fixture.mention({ text: "Plan the launch.", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([ANSWER]);
        const [refused, fallback] = fixture.model.agentPrompts();
        expect(refused?.model).toBe(AGENT_MODEL);
        expect(fallback?.model).toBe(REFUSAL_FALLBACK_MODEL);
        // The refused reply is dropped.
        expect(messageTexts(fallback!)).not.toContain(REFUSED);

        await fixture.mention({
          text: "Thanks.",
          ts: "1712345.000200",
          threadTs: THREAD_TS,
        });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([ANSWER, "Noted."]);
        expect(fixture.model.agentPrompts()[2]?.model).toBe(AGENT_MODEL);
      });

      it("keeps the fallback model for the rest of the Turn", async () => {
        vi.stubEnv("AI_REFUSAL_FALLBACK_MODEL", REFUSAL_FALLBACK_MODEL);
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          { text: REFUSED, refusal: true },
          { text: "", toolCalls: [{ name: "systemTime", arguments: {} }] },
          ANSWER,
        );

        await fixture.mention({ text: "Plan the launch.", ts: THREAD_TS });
        await fixture.drain();

        expect(fixture.slackPosts(THREAD_TS)).toEqual([ANSWER]);
        expect(fixture.model.agentPrompts().map(({ model }) => model)).toEqual([
          AGENT_MODEL,
          REFUSAL_FALLBACK_MODEL,
          REFUSAL_FALLBACK_MODEL,
        ]);
      });
    });

    describe("model-prompt:refusal-without-fallback", () => {
      it("ends the Turn with a content policy note and no second request", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({ text: REFUSED, refusal: true });

        await fixture.mention({ text: "Plan the launch.", ts: THREAD_TS });
        await fixture.drain();

        const posts = fixture.slackPosts(THREAD_TS);
        expect(posts).toHaveLength(1);
        expect(posts[0]).toContain("content policy");
        expect(fixture.model.agentPrompts()).toHaveLength(1);
      });
    });

    describe("model-prompt:provider-error-partial-text", () => {
      it("posts the refused text, marked as cut off, before the content policy note", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply({ text: REFUSED, refusal: true });

        await fixture.mention({ text: "Plan the launch.", ts: THREAD_TS });
        await fixture.drain();

        const [post] = fixture.slackPosts(THREAD_TS);
        expect(post).toBe(
          `${REFUSED}\n\n[Response interrupted before completion]\n\n${post!.split("\n\n").at(-1)}`,
        );
        expect(post!.split("\n\n").at(-1)).toContain("content policy");
      });
    });
  },
);
