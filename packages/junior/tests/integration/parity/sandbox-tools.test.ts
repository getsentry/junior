import { describe, expect, it } from "vitest";
import type { AgentPrompt, AgentStep } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

// Sandbox tools on both engines. The fixture's Sandbox is a temp directory
// on this host, so each tool really reads and writes files.

const THREAD_TS = "1712345.000100";
const NOTES = "/vercel/sandbox/notes.txt";

function call(name: string, args: Record<string, unknown>): AgentStep {
  return { text: "", toolCalls: [{ name, arguments: args }] };
}

/** The tool result that the model read after each tool step, in order. */
function toolResults(prompts: readonly AgentPrompt[]): unknown[] {
  return prompts.flatMap((prompt) => {
    const content = prompt.messages.at(-1)?.content;
    if (!Array.isArray(content)) return [];
    return content.flatMap((block) => {
      if (block["type"] !== "tool_result") return [];
      const text = String(block["content"]);
      return [block["is_error"] ? { error: text } : JSON.parse(text)];
    });
  });
}

describe.each(ENGINES)("sandbox tools on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:read-write-edit-file", () => {
    it("writes, edits and reads a file, and fails an edit that does not match once", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        call("writeFile", { path: NOTES, content: "alpha\nbeta\nomega\n" }),
        call("editFile", {
          path: NOTES,
          edits: [{ old_text: "beta", new_text: "gamma" }],
        }),
        call("editFile", {
          path: NOTES,
          edits: [{ old_text: "missing", new_text: "x" }],
        }),
        call("editFile", {
          path: NOTES,
          edits: [{ old_text: "a", new_text: "b" }],
        }),
        call("readFile", { path: NOTES, offset: 2, limit: 1 }),
        "Done.",
      );

      await fixture.mention({ text: "Update the notes.", ts: THREAD_TS });
      await fixture.drain();

      expect(toolResults(fixture.model.agentPrompts())).toEqual([
        { bytes_written: 17, path: NOTES, target: NOTES },
        {
          diff: " 1 alpha\n-2 beta\n+2 gamma\n 3 omega",
          first_changed_line: 2,
          path: NOTES,
          replacements: 1,
          target: NOTES,
          truncated: false,
        },
        {
          error: `Could not find edits[0] in ${NOTES}. old_text must match exactly including whitespace and newlines.`,
        },
        {
          error: expect.stringMatching(
            /^Found \d+ occurrences of edits\[0\] in \/vercel\/sandbox\/notes\.txt\. Each old_text must be unique\./,
          ),
        },
        expect.objectContaining({
          content: "gamma",
          start_line: 2,
          end_line: 2,
          truncated: true,
        }),
      ]);
      expect(String(await fixture.sandbox.readFile(NOTES))).toBe(
        "alpha\ngamma\nomega\n",
      );
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Done."]);
    });
  });
});
