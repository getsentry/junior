// A Slack channel or DM has a configuration that setConfiguration changes, on
// each engine. The Turn reads it from the Slack Destination, as main does.
import { describe, expect, it } from "vitest";
import { messageTexts, type AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";

/** The tool results in the prompt's last message. */
function toolResults(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return [];
  return last.content.filter((block) => block["type"] === "tool_result");
}

function setConfiguration(key: string, value: string) {
  return {
    text: "",
    toolCalls: [
      {
        name: "executeTool",
        arguments: { tool_name: "setConfiguration", arguments: { key, value } },
      },
    ],
  };
}

function channelResult(key: string, value: string) {
  return expect.objectContaining({
    content: JSON.stringify({
      channel: { entries: [{ key, value }] },
      warning: `No installed plugin reads "${key}". Known keys: `,
    }),
    is_error: false,
  });
}

describe.each(ENGINES)("configuration on %s", { timeout: 30_000 }, (engine) => {
  describe("tools-guardian:set-configuration-in-slack", () => {
    it("sets a channel's and a DM's configuration", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        setConfiguration("github.repo", "getsentry/junior"),
        "Done.",
        setConfiguration("sentry.org", "sentry"),
        "Done.",
      );

      await fixture.mention({ text: "Set the repo.", ts: "1712345.000100" });
      await fixture.drain();
      await fixture.directMessage({
        text: "Set the org.",
        ts: "1712345.000200",
      });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(toolResults(prompts[1]!)).toEqual([
        channelResult("github.repo", "getsentry/junior"),
      ]);
      expect(toolResults(prompts[3]!)).toEqual([
        channelResult("sentry.org", "sentry"),
      ]);
    });
  });

  describe("model-prompt:configuration-block", () => {
    it("shows the channel's configuration in a new thread's Turn context", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        setConfiguration("github.repo", "getsentry/junior"),
        "Done.",
        "It is getsentry/junior.",
      );

      await fixture.mention({ text: "Set the repo.", ts: "1712345.000100" });
      await fixture.drain();
      await fixture.mention({
        text: "Which repo do you use?",
        ts: "1712345.000300",
      });
      await fixture.drain();

      const [setPrompt, , askPrompt] = fixture.model.agentPrompts();
      expect(messageTexts(setPrompt!).join("\n")).not.toContain(
        "<configuration>",
      );
      expect(messageTexts(askPrompt!)).toContainEqual(
        expect.stringContaining(
          [
            "<configuration>",
            "Ambient provider defaults; explicit targets win. A link or reference that is only context is not a target.",
            "- github.repo: getsentry/junior",
            "</configuration>",
          ].join("\n"),
        ),
      );
    });
  });
});
