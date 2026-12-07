// The instructions of a Space in the prompts of a Conversation in it, on
// each engine.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const INSTRUCTIONS = "Target the release/2.0 branch in every pull request.";
const CHANGED = "Target the release/3.0 branch in every pull request.";

const spaceSchema = z.object({
  id: z.string(),
  rootConversationId: z.string(),
});

describe.each(ENGINES)(
  "Space instructions on %s",
  { timeout: 60_000 },
  (engine) => {
    describe("product-features:space-instructions-in-turn", () => {
      it("gives a Conversation in the Space its instructions on its first Turn and after each edit", async () => {
        const fixture = await createEngineFixture({ engine });
        const send = async (path: string, method: string, body: unknown) => {
          const response = await fixture.webRequest(path, {
            method,
            headers: { "content-type": "application/json" },
            body: JSON.stringify(body),
          });
          expect(response.ok).toBe(true);
          return response;
        };
        const space = spaceSchema.parse(
          await (
            await send("/api/spaces", "POST", {
              name: "Billing",
              instructions: INSTRUCTIONS,
            })
          ).json(),
        );
        const conversationId = space.rootConversationId;
        const turn = async (text: string) => {
          await fixture.webMessage({ text, conversationId });
          await fixture.drain();
          return JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages);
        };
        fixture.model.reply("Fixed.", "Added.", "Opened.", "Done.");

        expect(await turn("Fix the retry bug.")).toContain(INSTRUCTIONS);
        // Only the first Turn's context in history has them.
        expect(
          (await turn("Also add a test.")).split(INSTRUCTIONS),
        ).toHaveLength(2);

        await send(`/api/spaces/${space.id}`, "PATCH", {
          instructions: CHANGED,
        });
        const changed = await turn("Now open the pull request.");
        expect(changed).toContain(
          "Space members changed the instructions for this Space.",
        );
        expect(changed.split(CHANGED)).toHaveLength(2);

        await send(`/api/spaces/${space.id}`, "PATCH", { instructions: "" });
        expect(await turn("Thanks.")).toContain(
          "This Conversation no longer has Space instructions.",
        );
      });
    });
  },
);
