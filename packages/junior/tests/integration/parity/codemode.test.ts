import { describe, expect, it } from "vitest";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  type Engine,
  ENGINES,
} from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const DONE = "All set.";

/** The text of the last tool result that the model got. */
function lastToolResult(prompt: AgentPrompt): string {
  const blocks = prompt.messages.flatMap((message) =>
    typeof message.content === "string" ? [] : message.content,
  );
  const result = blocks
    .filter((block) => block["type"] === "tool_result")
    .at(-1);
  return typeof result?.["content"] === "string" ? result["content"] : "";
}

/** Run one `codemode` call with `code`, and return what the model got back. */
async function runScript(engine: Engine, code: string): Promise<string> {
  const fixture = await createEngineFixture({ engine });
  fixture.model.reply(
    { text: "", toolCalls: [{ name: "codemode", arguments: { code } }] },
    DONE,
  );
  await fixture.mention({ text: "Run the script.", ts: THREAD_TS });
  await fixture.drain();

  const prompts = fixture.model.agentPrompts();
  expect(prompts).toHaveLength(2);
  expect(fixture.slackPosts(THREAD_TS)).toContain(DONE);
  return lastToolResult(prompts[1]!);
}

describe.each(ENGINES)("Code Mode on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:codemode-runs-script-tools", () => {
    it("runs a script's calls and returns its output, value and call lines", async () => {
      const result = await runScript(
        engine,
        'const time = await tools.systemTime({}); text("checked"); return typeof time;',
      );

      expect(result).toBe(
        [
          "Script completed.",
          "Tool calls (1):",
          "1. systemTime: ok",
          "Output:",
          "checked",
          "Return value:",
          "object",
        ].join("\n"),
      );
    });
  });

  describe("tools-guardian:codemode-model-only-refused", () => {
    it("refuses a model-only tool and redirects executeTool in a script", async () => {
      const result = await runScript(
        engine,
        [
          'for (const call of [() => tools.searchTools({ query: "time" }), () => tools.executeTool({ tool_name: "systemTime", arguments: {} })]) {',
          "  try { await call(); } catch (error) { text(error.message); }",
          "}",
        ].join("\n"),
      );

      expect(result).toContain("1. searchTools: failed");
      expect(result).toContain(
        "searchTools does not run in a script. Call it directly before the script, then call each result as tools.<tool_name>(args).",
      );
      expect(result).toContain("2. executeTool: failed");
      expect(result).toContain(
        "executeTool does not run in a script. Call tools.systemTime(arguments) directly, with only the object from the executeTool arguments field.",
      );
    });
  });
});
