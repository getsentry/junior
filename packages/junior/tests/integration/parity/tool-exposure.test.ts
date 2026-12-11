// Where a tool can be called, on each engine: a catalog tool called
// directly is refused with a pointer to executeTool, and a run lists only
// the run-built tools its capabilities allow.
import { describe, expect, it } from "vitest";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";

const direct = (name: string, args: Record<string, unknown>): AgentStep => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});

function firstResult(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return (
    block && { content: String(block["content"]), isError: block["is_error"] }
  );
}

/** The results of a Slack Turn that calls a catalog tool directly, then a
 * direct tool twice. */
async function toolTurn(engine: (typeof ENGINES)[number]) {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply(
    direct("listSpaces", {}),
    direct("systemTime", {}),
    direct("systemTime", { timezone: 5 }),
    "Done.",
  );
  await fixture.mention({ text: "what time is it?", ts: THREAD_TS });
  await fixture.drain();
  return fixture.model.agentPrompts().slice(1).map(firstResult);
}

// The tools that a run builds from its capabilities, such as image input or
// a channel that takes files.
const RUN_BUILT = [
  "viewImage",
  "imageGenerate",
  "sendFiles",
  "createPreview",
  "addReaction",
  "slackCanvasCreate",
];

describe.each(ENGINES)("Tool exposure on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:exposure-routing", () => {
    it("refuses a catalog tool called directly, and names executeTool", async () => {
      const results = await toolTurn(engine);

      expect(results[0]).toEqual({
        content:
          "`listSpaces` is a catalog tool, not in your tool list. Call executeTool with tool_name `listSpaces` and the same arguments.",
        isError: true,
      });
      expect(results[1]?.isError).toBe(false);
      expect(results[2]).toEqual({
        content:
          "Invalid tool arguments: timezone: Invalid input: expected string, received number",
        isError: true,
      });
    });
  });

  describe("tools-guardian:run-built-tools-by-capability", () => {
    it("lists the run-built tools that a Slack channel and a web Conversation can use", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Slack.", "Web.");
      await fixture.mention({ text: "hi", ts: THREAD_TS });
      await fixture.drain();
      await fixture.webMessage({ text: "hi" });
      await fixture.drain();
      const [slack, web] = fixture.model
        .agentPrompts()
        .map(({ tools }) =>
          tools
            .map(({ name }) => name)
            .filter((name) => RUN_BUILT.includes(name)),
        );

      expect({ slack, web }).toEqual({
        slack: ["viewImage", "sendFiles"],
        web: ["viewImage", "sendFiles"],
      });
    });
  });
});
