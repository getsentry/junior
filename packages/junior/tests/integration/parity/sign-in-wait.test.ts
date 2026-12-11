// A sign-in wait on each engine: the other calls of its step still run, and
// the wait outlasts its link.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { MCP_AUTH_SESSION_TTL_MS } from "@/chat/mcp/auth-store";
import { OAUTH_STATE_TTL_MS } from "@/chat/oauth-flow";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000100";
const DONE = "All set.";

const budgetPlugin = defineJuniorPlugin({
  manifest: {
    name: EVAL_MCP_AUTH_PROVIDER,
    displayName: "Eval Auth",
    description: "Budgets",
    mcp: {
      transport: "http",
      url: EVAL_MCP_SERVER_URL,
      allowedTools: ["budget-echo"],
    },
  },
});

/** A plugin whose `bump` tool counts its runs. */
function counterPlugin() {
  const runs = { count: 0 };
  const plugin = defineJuniorPlugin({
    manifest: {
      name: "counter",
      displayName: "Counter",
      description: "Counts",
    },
    hooks: {
      tools: () => ({
        bump: definePluginTool({
          exposure: "direct",
          annotations: {
            destructiveHint: false,
            idempotentHint: true,
            openWorldHint: false,
            readOnlyHint: true,
          },
          outputSchema: pluginToolOutputSchema,
          description: "Count a run.",
          inputSchema: z.object({}),
          execute: () => {
            runs.count += 1;
            return { count: runs.count };
          },
        }),
      }),
    },
  });
  return { plugin, runs };
}

// The Slack person that the fixture mentions as, in the dashboard.
const SLACK_PERSON_EMAIL = "testuser@example.com";

const batch = (...calls: [string, Record<string, unknown>][]) => ({
  text: "",
  toolCalls: calls.map(([name, args]) => ({ name, arguments: args })),
});

/** The newest tool results in the prompt, as `[text, isError]`. */
function toolResults(prompt: AgentPrompt): [string, boolean][] {
  const message = [...prompt.messages]
    .reverse()
    .find(
      (candidate) =>
        typeof candidate.content !== "string" &&
        candidate.content.some((block) => block["type"] === "tool_result"),
    );
  if (!message || typeof message.content === "string") return [];
  return message.content.flatMap((block) =>
    block["type"] === "tool_result"
      ? [[JSON.stringify(block["content"]), block["is_error"] === true]]
      : [],
  );
}

describe.each(ENGINES)("Sign-in waits on %s", { timeout: 60_000 }, (engine) => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("turn-lifecycle:sign-in-wait-never-expires", () => {
    type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;
    const status = async (fixture: Fixture) => {
      const id = encodeURIComponent(fixture.conversationId(THREAD_TS));
      const response = await fixture.dashboardRequest(
        SLACK_PERSON_EMAIL,
        `/api/conversations/${id}`,
      );
      return ((await response.json()) as { status: unknown }).status;
    };

    it("keeps waiting for an MCP sign-in after its link expires", async () => {
      const fixture = await createEngineFixture({
        engine,
        plugins: [budgetPlugin],
      });
      fixture.model.reply(
        batch([
          "searchMcpTools",
          { provider: EVAL_MCP_AUTH_PROVIDER, intent: "look up the budget" },
        ]),
      );
      await fixture.mention({ text: "Find the budget.", ts: THREAD_TS });
      await fixture.drain();
      expect(await status(fixture)).toBe("needs_input");

      await fixture.advanceTime(MCP_AUTH_SESSION_TTL_MS / 1000 + 60);
      // The heartbeat's sweep ends a wait that no wake reaches.
      await fixture.heartbeat();
      await fixture.drain();

      expect(await status(fixture)).toBe("needs_input");
    });

    it("keeps waiting for a plugin sign-in after its link expires", async () => {
      vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
      vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
      const fixture = await createEngineFixture({
        engine,
        plugins: [evalOAuthPlugin],
      });
      fixture.model.reply(batch(["evalOauth_issues", {}]));
      await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
      await fixture.drain();
      expect(await status(fixture)).toBe("needs_input");

      await fixture.advanceTime(OAUTH_STATE_TTL_MS / 1000 + 60);
      // The heartbeat's sweep ends a wait that no wake reaches.
      await fixture.heartbeat();
      await fixture.drain();

      expect(await status(fixture)).toBe("needs_input");
    });
  });

  describe("tools-guardian:sign-in-wait-runs-other-calls", () => {
    it("runs the other calls of the step that waits for a sign-in", async () => {
      vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
      vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
      const counter = counterPlugin();
      const fixture = await createEngineFixture({
        engine,
        plugins: [evalOAuthPlugin, counter.plugin],
      });
      fixture.model.reply(
        batch(["evalOauth_issues", {}], ["counter_bump", {}]),
        DONE,
      );
      await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
      await fixture.drain();
      const links = slackApiOutbox.authorizationLinks(TEST_USER_ID);
      expect(links).toHaveLength(1);

      await fixture.approve(links[0]!);
      await fixture.drain();

      expect(counter.runs.count).toBe(1);
      expect(toolResults(fixture.model.agentPrompts()[1]!)).toContainEqual([
        expect.stringContaining("count"),
        false,
      ]);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });
  });
});
