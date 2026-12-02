// A tool call whose arguments fail the tool's schema gets the same error on
// each engine: main's own parse of the model's arguments, before any coercion.
import { describe, expect, it } from "vitest";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

/** The tool results in the prompt's last message. */
function toolResults(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return [];
  return last.content.filter((block) => block["type"] === "tool_result");
}

describe.each(ENGINES)(
  "tool arguments on %s",
  { timeout: 30_000 },
  (engine) => {
    describe("tools-guardian:invalid-arguments", () => {
      it("gives the model main's validation error and does not run the tool", async () => {
        const fixture = await createEngineFixture({ engine });
        fixture.model.reply(
          {
            text: "",
            toolCalls: [{ name: "systemTime", arguments: { timezone: 123 } }],
          },
          "Done.",
        );

        await fixture.mention({
          text: "What time is it?",
          ts: "1712345.000100",
        });
        await fixture.drain();

        expect(toolResults(fixture.model.agentPrompts()[1]!)).toEqual([
          expect.objectContaining({
            content:
              "Invalid tool arguments: timezone: Invalid input: expected string, received number",
            is_error: true,
          }),
        ]);
      });
    });
  },
);
