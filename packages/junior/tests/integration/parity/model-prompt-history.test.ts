// The agent history that each model request carries on each engine: a later
// Turn's request repeats the earlier Turns' messages byte for byte, with
// their tool calls, and adds nothing for the host's own events.
import { describe, expect, it } from "vitest";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import { withoutCacheMarkers } from "../../fixtures/anthropic-stream";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

const THREAD_TS = "1712345.000100";
const NEXT_TS = "1712345.000200";
const TOOL_CALL_ID = "toolu_parity_history";
const TOOL_ARGUMENTS = { timezone: "America/Los_Angeles" };

const bytes = (messages: AgentPrompt["messages"]) =>
  JSON.stringify(withoutCacheMarkers(messages));

describe.each(ENGINES)("Model history on %s", { timeout: 60_000 }, (engine) => {
  describe("model-prompt:history-current-version", () => {
    it("repeats the earlier Turn's messages and tool calls byte for byte in the next Turn's request", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        {
          text: "",
          toolCalls: [
            { name: "systemTime", arguments: TOOL_ARGUMENTS, id: TOOL_CALL_ID },
          ],
        },
        "First response.",
        "Second response.",
      );

      await fixture.mention({ text: "what time is it?", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "and in Vienna?",
        ts: NEXT_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const [, afterTool, next] = fixture.model.agentPrompts();
      const earlier = afterTool!.messages;
      // The tool call as the model sent it.
      expect(withoutCacheMarkers(earlier.slice(-2, -1))).toEqual([
        {
          role: "assistant",
          content: [
            {
              type: "tool_use",
              id: TOOL_CALL_ID,
              name: "systemTime",
              input: TOOL_ARGUMENTS,
            },
          ],
        },
      ]);
      expect(bytes(next!.messages.slice(0, earlier.length))).toBe(
        bytes(earlier),
      );
      // Only the earlier reply and the new input, its context and its
      // instruction, follow: the Turns' starts, ends and posts add nothing.
      const added = next!.messages.slice(earlier.length);
      expect(added.map(({ role }) => role)).toEqual([
        "assistant",
        "user",
        "user",
      ]);
      expect(withoutCacheMarkers(added.slice(0, 1))).toEqual([
        {
          role: "assistant",
          content: [{ type: "text", text: "First response." }],
        },
      ]);
      expect(JSON.stringify(added[2])).toContain("and in Vienna?");
      expect(fixture.slackPosts(THREAD_TS)).toEqual([
        "First response.",
        "Second response.",
      ]);
    });
  });
});
