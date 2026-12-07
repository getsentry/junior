// User customization on both engines: each person's Turn carries only their
// own saved text, and stores it as a Turn context that the dashboard shows.
import { describe, expect, it } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const OTHER_VIEWER = "other.viewer@example.com";
const OWN = "Answer in one short sentence.";
const OTHERS = "Answer with a bullet list.";

describe.each(ENGINES)(
  "User customization on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("model-prompt:user-customization-block", () => {
      it("gives each person only their own text, and stores it for the dashboard", async () => {
        const fixture = await createEngineFixture({
          engine,
          experimental: { "user-customization": true },
        });
        const save = async (customization: string, viewerEmail?: string) =>
          await fixture.webRequest(
            "/api/user-customization",
            {
              method: "PUT",
              headers: { "content-type": "application/json" },
              body: JSON.stringify({ customization }),
            },
            viewerEmail,
          );
        expect((await save(OWN)).status).toBe(200);
        expect((await save(OTHERS, OTHER_VIEWER)).status).toBe(200);
        fixture.model.reply("First.", "Second.");

        const conversationId = await fixture.webMessage({ text: "first" });
        await fixture.drain();
        await fixture.webJoin(conversationId, OTHER_VIEWER);
        await fixture.webMessage({
          text: "second",
          conversationId,
          viewerEmail: OTHER_VIEWER,
        });
        await fixture.drain();

        // The last text of a prompt that names a customization is its own
        // Turn context; earlier Turns' contexts come before it.
        const customizationOf = (index: number) =>
          messageTexts(fixture.model.agentPrompts()[index]!)
            .filter((text) => text.includes(OWN) || text.includes(OTHERS))
            .at(-1);
        expect(customizationOf(0)).toContain(OWN);
        expect(customizationOf(1)).toContain(OTHERS);
        expect(customizationOf(1)).not.toContain(OWN);
        const stored = (await fixture.events(conversationId)).flatMap(
          ({ type, payload }) =>
            type === "turn_context" && payload["kind"] === "user_customization"
              ? [payload["content"]]
              : [],
        );
        expect(stored).toEqual([{ text: OWN }, { text: OTHERS }]);
      });
    });
  },
);
