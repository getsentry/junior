// What the model gets back from a tool call on each engine: a thrown error,
// a structured result, a refused URL, and a tool that the Conversation
// disables.
import { describe, expect, it } from "vitest";
import * as z from "zod";
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import {
  createEngineFixture,
  ENGINES,
  type Engine,
} from "../../fixtures/engine";

const READ_ONLY = {
  destructiveHint: false,
  idempotentHint: true,
  openWorldHint: false,
  readOnlyHint: true,
} as const;

const THREAD_TS = "1712345.000100";
const NO_CONFIGURATION =
  "This conversation has no Slack channel or Space, so it has no configuration to change.";

const resultsPlugin = defineJuniorPlugin({
  manifest: {
    name: "results",
    displayName: "Results",
    description: "Result test tools",
  },
  hooks: {
    tools: () => ({
      fails: definePluginTool({
        exposure: "direct",
        annotations: READ_ONLY,
        outputSchema: pluginToolOutputSchema,
        description: "Fail.",
        inputSchema: z.object({}),
        execute: () => {
          throw new Error("The disk is full.");
        },
      }),
      report: definePluginTool({
        exposure: "direct",
        annotations: READ_ONLY,
        outputSchema: pluginToolOutputSchema,
        description: "Give a structured result.",
        inputSchema: z.object({}),
        execute: () => ({ count: 2, names: ["a", "b"] }),
      }),
      broken: definePluginTool({
        exposure: "direct",
        annotations: READ_ONLY,
        outputSchema: pluginToolOutputSchema,
        description: "Give text where an object is due.",
        inputSchema: z.object({}),
        // A plugin that breaks its own output schema, as an untyped one can.
        execute: () => JSON.parse('"plain text"'),
      }),
    }),
  },
});

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});

const SET_ORG = call("executeTool", {
  tool_name: "setConfiguration",
  arguments: { key: "github.org", value: "getsentry" },
});

function firstResult(prompt: AgentPrompt) {
  const last = prompt.messages.at(-1);
  if (!last || typeof last.content === "string") return undefined;
  const block = last.content.find((part) => part["type"] === "tool_result");
  return block && { content: block["content"], isError: block["is_error"] };
}

/** Runs the calls in one Slack Turn and returns each result and the posts. */
async function runCalls(
  engine: Engine,
  ...calls: Array<ReturnType<typeof call>>
) {
  const fixture = await createEngineFixture({
    engine,
    plugins: [resultsPlugin],
  });
  fixture.model.reply(...calls, "Done.");
  await fixture.mention({ text: "Use the tools.", ts: "1712345.000100" });
  await fixture.drain();
  return {
    results: fixture.model.agentPrompts().slice(1).map(firstResult),
    posts: fixture.slackPosts("1712345.000100"),
  };
}

describe.each(ENGINES)("tool results on %s", { timeout: 60_000 }, (engine) => {
  describe("tools-guardian:tool-error-to-model", () => {
    it("gives the thrown message as an error result and goes on", async () => {
      const { results, posts } = await runCalls(
        engine,
        call("results_fails", {}),
      );

      expect(results).toEqual([
        { content: "The disk is full.", isError: true },
      ]);
      expect(posts).toEqual(["Done."]);
    });
  });

  describe("tools-guardian:structured-result-required", () => {
    it("gives a structured result as JSON text and refuses one that is not", async () => {
      const { results } = await runCalls(
        engine,
        call("results_report", {}),
        call("results_broken", {}),
      );

      expect(results[0]).toEqual({
        content: '{"count":2,"names":["a","b"]}',
        isError: false,
      });
      expect(results[1]).toMatchObject({ isError: true });
      expect(results[1]?.content).toContain(
        "Invalid input: expected object, received string",
      );
    });
  });

  describe("tools-guardian:web-fetch-public-only", () => {
    it("refuses a private address and a non-http scheme", async () => {
      const { results } = await runCalls(
        engine,
        call("webFetch", { url: "http://127.0.0.1:8080/admin" }),
        call("webFetch", { url: "file:///etc/passwd" }),
      );

      expect(results).toEqual([
        {
          content: "Private IPv4 addresses are blocked. Use a public URL.",
          isError: true,
        },
        { content: "Only http(s) URLs are allowed", isError: true },
      ]);
    });
  });

  describe("tools-guardian:set-configuration-disabled-without-location", () => {
    it("refuses setConfiguration in a web Conversation with no Space", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply(
        call("executeTool", {
          tool_name: "setConfiguration",
          arguments: { key: "github.org", value: "getsentry" },
        }),
        "Done.",
      );
      await fixture.webMessage({ text: "Set the GitHub org." });
      await fixture.drain();
      const result = firstResult(fixture.model.agentPrompts()[1]!);

      expect(result).toMatchObject({ isError: true });
      expect(result?.content).toContain(
        "This conversation has no Slack channel or Space",
      );
    });

    it("refuses setConfiguration for a web message in a Slack Conversation", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.reply("Hi.", SET_ORG, "Done.");
      await fixture.mention({ text: "hello", ts: THREAD_TS });
      await fixture.drain();
      const threadId = fixture.conversationId(THREAD_TS);
      await fixture.webJoin(threadId);
      await fixture.webMessage({
        conversationId: threadId,
        text: "Set the GitHub org.",
      });
      await fixture.drain();

      expect(firstResult(fixture.model.agentPrompts()[2]!)).toEqual({
        content: expect.stringContaining(NO_CONFIGURATION),
        isError: true,
      });
    });

    it("refuses setConfiguration in a person's Turn in a Slack root's Thread", async () => {
      const fixture = await createEngineFixture({ engine });
      fixture.model.replyIn("IN-THREAD", SET_ORG, "Done.");
      fixture.model.replyIn("TASK-THREAD", "TASK-DONE");
      fixture.model.reply(
        call("startAgent", {
          task: "TASK-THREAD.",
          title: "Dig",
          kind: "thread",
        }),
        "Started.",
        "Noted.",
      );
      await fixture.mention({ text: "dig in", ts: THREAD_TS });
      await fixture.drain();
      const started = firstResult(fixture.model.agentPrompts()[1]!);
      const threadId = JSON.parse(String(started?.content)).conversation_id;
      await fixture.webJoin(fixture.conversationId(THREAD_TS));
      await fixture.webMessage({ text: "IN-THREAD", conversationId: threadId });
      await fixture.drain();

      const prompts = fixture.model
        .agentPrompts()
        .filter((prompt) => JSON.stringify(prompt).includes("IN-THREAD"));
      expect(firstResult(prompts[1]!)).toEqual({
        content: expect.stringContaining(NO_CONFIGURATION),
        isError: true,
      });
    });
  });
});
