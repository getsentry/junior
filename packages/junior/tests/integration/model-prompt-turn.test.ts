import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { TURN_LIMIT_WRAP_UP_MESSAGE } from "@/chat/tool-runtime/turn-limit";
import type { AgentPrompt } from "../fixtures/ai-gateway";
import { createEngineFixture } from "../fixtures/engine";

const THREAD_TS = "1712345.000100";
const LATER_TS = "1712345.000200";
const GUIDANCE = "Name the deploy region in every deploy answer.";

const timeCall = {
  text: "",
  toolCalls: [{ name: "systemTime", arguments: { timezone: "UTC" } }],
};

const guidancePlugin = defineJuniorPlugin({
  manifest: {
    name: "deploys",
    displayName: "Deploys",
    description: "Deploy guidance",
  },
  hooks: { systemPrompt: () => [{ text: GUIDANCE }] },
});

function toolResults(prompt: AgentPrompt): string {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return "";
  return last.content
    .flatMap((block) =>
      block["type"] === "tool_result" && typeof block["content"] === "string"
        ? [block["content"]]
        : [],
    )
    .join("\n");
}

describe("Model prompt", { timeout: 30_000 }, () => {
  describe("model-prompt:plugin-system-prompt-contributions", () => {
    it("adds a plugin's guidance after the core rules on every Turn", async () => {
      const fixture = await createEngineFixture({ plugins: [guidancePlugin] });
      fixture.model.reply("Deployed in us-east.", "Still us-east.");

      await fixture.mention({ text: "where did it deploy?", ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({
        text: "and now?",
        ts: LATER_TS,
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      const systems = fixture.model.agentPrompts().map(({ system }) => system);
      expect(systems).toHaveLength(2);
      expect(systems[1]).toBe(systems[0]);
      const block = systems[0]!.slice(
        systems[0]!.indexOf("<plugin-system-context>"),
      );
      expect(block).toContain(GUIDANCE);
      expect(systems[0]!.indexOf("<plugin-system-context>")).toBeGreaterThan(
        systems[0]!.indexOf("# Personality"),
      );
    });
  });

  describe("turn-lifecycle:tool-call-and-cost-limit", () => {
    it("gives the first tool batch past the limit the wrap-up, and the model replies", async () => {
      const fixture = await createEngineFixture({
        limits: { maxToolCallsPerTurn: 1 },
      });
      fixture.model.reply(timeCall, timeCall, "Done so far.");

      await fixture.mention({ text: "what time is it?", ts: THREAD_TS });
      await fixture.drain();

      const prompts = fixture.model.agentPrompts();
      expect(toolResults(prompts[1]!)).not.toContain(
        TURN_LIMIT_WRAP_UP_MESSAGE,
      );
      expect(toolResults(prompts[2]!)).toContain(TURN_LIMIT_WRAP_UP_MESSAGE);
      expect(fixture.slackPosts(THREAD_TS)).toEqual(["Done so far."]);
    });
  });

  describe("model-prompt:turn-limit-stop", () => {
    it("fails the Turn with the limit reply when the model calls a tool after the wrap-up", async () => {
      const fixture = await createEngineFixture({
        limits: { maxToolCallsPerTurn: 1 },
      });
      fixture.model.reply(timeCall, timeCall, timeCall);

      await fixture.mention({ text: "what time is it?", ts: THREAD_TS });
      await fixture.drain();

      expect(fixture.model.agentRequests()).toBe(3);
      const events = await fixture.events(fixture.threadId(THREAD_TS));
      expect(
        events.filter((event) => event.type === "tool_result"),
      ).toHaveLength(2);
      const posts = fixture.slackPosts(THREAD_TS);
      expect(posts).toHaveLength(1);
      expect(posts[0]).toMatch(
        /^I couldn't finish this request because this turn reached its execution limit\./,
      );
    });
  });
});
