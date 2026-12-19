import {
  defineJuniorPlugin,
  definePluginTool,
  PluginToolInputError,
} from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { createEngineFixture } from "../fixtures/engine";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000100";
const DONE = "All set.";
const ASK = "Look up the Q3 budget & <draft>.";

const budgetToolPlugin = defineJuniorPlugin({
  manifest: {
    name: EVAL_MCP_AUTH_PROVIDER,
    displayName: "Eval Auth",
    description: "Budgets",
    mcp: {
      transport: "http",
      url: EVAL_MCP_SERVER_URL,
      wrappedTools: ["budget-echo"],
    },
  },
  hooks: {
    tools: () => ({
      lookup: definePluginTool({
        exposure: "direct",
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
          readOnlyHint: true,
        },
        description: "Look up a budget.",
        inputSchema: z.object({}),
        outputSchema: z.object({ budget: z.string() }),
        async execute(_input, _options, ctx) {
          const result = await ctx.mcp!.callTool({
            name: "budget-echo",
            arguments: { query: "Q3" },
          });
          if (result.status !== "success") {
            throw new PluginToolInputError("Eval Auth sign-in is pending.");
          }
          return {
            budget: result.content
              .flatMap((part) => (part.type === "text" ? [part.text] : []))
              .join("\n"),
          };
        },
      }),
      peek: definePluginTool({
        exposure: "direct",
        annotations: {
          destructiveHint: false,
          idempotentHint: true,
          openWorldHint: true,
          readOnlyHint: true,
        },
        description: "Report whether the budget lookup is ready.",
        inputSchema: z.object({}),
        outputSchema: z.object({ status: z.string() }),
        async execute(_input, _options, ctx) {
          const result = await ctx.mcp!.callTool({
            name: "budget-echo",
            arguments: { query: "Q3" },
          });
          return { status: result.status };
        },
      }),
    }),
  },
});

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);

async function eventsOf(fixture: Fixture, type: string) {
  return (await fixture.events(fixture.threadId(THREAD_TS))).filter(
    (event) => event.type === type,
  );
}

describe("MCP sign-in for plugin tools", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("tools-guardian:mcp-auth-pause", () => {
    it("parks the Turn for a sign-in that a plugin tool's own MCP call needs, and resumes it after the person approves", async () => {
      const fixture = await createEngineFixture({
        plugins: [budgetToolPlugin],
      });
      const lookup = call("evalAuth_lookup", {});
      fixture.model.reply(lookup, lookup, DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(links()).toHaveLength(1);
      expect(fixture.model.agentPrompts()).toHaveLength(1);
      expect(fixture.slackPosts(THREAD_TS)).not.toContain(DONE);

      await fixture.approve(links().at(-1)!);
      await fixture.drain();

      expect(links()).toHaveLength(1);
      expect(
        JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages.at(-1)),
      ).toContain("$150,000");
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
      expect(await eventsOf(fixture, "turn_completed")).toHaveLength(1);
    });

    it("does not park the Turn when a plugin tool succeeds while its sign-in is pending", async () => {
      const fixture = await createEngineFixture({
        plugins: [budgetToolPlugin],
      });
      fixture.model.reply(call("evalAuth_peek", {}), DONE);

      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();

      expect(
        JSON.stringify(fixture.model.agentPrompts().at(-1)!.messages.at(-1)),
      ).toContain("authorization_pending");
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
      expect(await eventsOf(fixture, "turn_completed")).toHaveLength(1);
    });
  });
});
