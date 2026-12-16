import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { messageTexts, type AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { spaceSchema } from "@/spaces/schema/space";

function toolResults(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return [];
  return last.content.filter((block) => block["type"] === "tool_result");
}

function call(name: string, args: Record<string, unknown>) {
  return {
    text: "",
    toolCalls: [
      { name: "executeTool", arguments: { tool_name: name, arguments: args } },
    ],
  };
}

function setConfiguration(key: string, value: string | boolean) {
  return call("setConfiguration", { key, value });
}

const configurationBlock = (...entries: string[]) =>
  [
    "<configuration>",
    "Ambient provider defaults; explicit targets win. A link or reference that is only context is not a target.",
    ...entries,
    "</configuration>",
  ].join("\n");

function channelResult(key: string, value: string) {
  return expect.objectContaining({
    content: JSON.stringify({
      channel: { entries: [{ key, value }] },
      warning: `No installed plugin reads "${key}". Known keys: turn.engine, thread.kind`,
    }),
    is_error: false,
  });
}

describe.each(ENGINES)("configuration on %s", { timeout: 30_000 }, (engine) => {
  describe("tools-guardian:set-configuration-in-slack", () => {
    it("sets the Lead for new Slack Threads and can turn it off in the original Thread", async () => {
      const fixture = await createEngineFixture({ engine });
      const original = "1712345.050001";
      const optedIn = "1712345.050002";
      const optedOut = "1712345.050004";
      fixture.model.reply(
        setConfiguration("thread.kind", "yes"),
        setConfiguration("thread.kind", "lead"),
        "Enabled for new threads.",
        {
          text: "",
          toolCalls: [
            { name: "reply", arguments: { text: "The build passed." } },
          ],
        },
        setConfiguration("thread.kind", "thread"),
        "Disabled for new threads.",
        "Ordinary answer.",
      );
      await fixture.mention({ text: "Enable the Lead here.", ts: original });
      await fixture.drain();
      const prompts = fixture.model.agentPrompts();
      expect(toolResults(prompts[1]!)[0]).toMatchObject({
        is_error: true,
        content: expect.stringContaining(
          'Configuration key "thread.kind" takes one of: thread, lead',
        ),
      });
      expect(toolResults(prompts[2]!)[0]).toMatchObject({
        is_error: false,
        content: JSON.stringify({
          channel: { entries: [{ key: "thread.kind", value: "lead" }] },
        }),
      });
      await fixture.mention({ text: "Did the build pass?", ts: optedIn });
      await fixture.drain();
      expect(fixture.slackPosts(optedIn)).toEqual(["The build passed."]);
      await fixture.mention({
        text: "Disable the Lead here.",
        ts: "1712345.050003",
        threadTs: original,
      });
      await fixture.drain();
      expect(fixture.slackPosts(original)).toEqual([
        "Enabled for new threads.",
        "Disabled for new threads.",
      ]);
      await fixture.mention({
        text: "Tell me about the deploy.",
        ts: optedOut,
      });
      await fixture.drain();
      expect(fixture.slackPosts(optedOut)).toEqual(["Ordinary answer."]);
    });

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
          configurationBlock("- github.repo: getsentry/junior"),
        ),
      );
    });
  });

  describe("product-features:space-configuration-in-turn", () => {
    it("sets a Space's configuration from its Conversation, and the Space's next Conversation reads it", async () => {
      const fixture = await createEngineFixture({ engine });
      const space = spaceSchema.parse(
        await (
          await fixture.webRequest("/api/spaces", {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ name: "Configured" }),
          })
        ).json(),
      );
      const startInSpace = async (message: string) =>
        await fixture.webRequest("/api/threads", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            idempotencyKey: randomUUID(),
            message,
            spaceId: space.id,
            uploadIds: [],
          }),
        });
      fixture.model.reply(
        setConfiguration("github.repo", "getsentry/junior"),
        "Done.",
        "It is getsentry/junior.",
        setConfiguration("thread.kind", "lead"),
        "Choose Coordinator when creating a Space.",
      );

      await startInSpace("Set the repo.");
      await fixture.drain();
      await startInSpace("Which repo do you use?");
      await fixture.drain();
      await startInSpace("Enable the Lead here.");
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(toolResults(prompts[4]!)[0]).toMatchObject({
        is_error: true,
        content: expect.stringContaining("Select Coordinator"),
      });
      expect(toolResults(prompts[1]!)).toEqual([
        expect.objectContaining({
          content: expect.stringContaining(
            `"space":{"id":"${space.id}","name":"Configured"`,
          ),
          is_error: false,
        }),
      ]);
      expect(messageTexts(prompts[2]!)).toContainEqual(
        expect.stringContaining(
          configurationBlock("- github.repo: getsentry/junior"),
        ),
      );
    });
  });
});
