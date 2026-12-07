// A person's saved customization in their Turn's prompt on each engine.
import { describe, expect, it } from "vitest";
import { messageTexts } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

describe.each(ENGINES)(
  "User customization on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("model-prompt:user-customization-block", () => {
      it("gives the sender's escaped text to their Turn only", async () => {
        const fixture = await createEngineFixture({
          engine,
          experimental: { "user-customization": true },
        });
        const saved = await fixture.webRequest("/api/user-customization", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            customization: "Keep replies <short> & dry.",
          }),
        });
        fixture.model.reply("One.", "Two.");
        await fixture.webMessage({ text: "hi" });
        await fixture.drain();
        await fixture.webMessage({
          text: "hi from bob",
          viewerEmail: "bob@example.com",
        });
        await fixture.drain();
        const [alice, bob] = fixture.model
          .agentPrompts()
          .map((prompt) => messageTexts(prompt)[0]!);

        expect(saved.status).toBe(200);
        expect(alice).toContain(
          "</disabled-tools>\n\n<user-customization>\nKeep replies &lt;short&gt; &amp; dry.\n</user-customization>\n\n<context>",
        );
        expect(bob).not.toContain("<user-customization>");
      });
    });
  },
);
