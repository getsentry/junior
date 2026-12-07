// A sign-in wait in a sequential tool batch, on each engine: the calls after
// the one that waits do not run, and the model gets Pi's "No result
// provided" error for each of them once the person signs in. A sign-in wait
// also outlasts its link.
import {
  defineJuniorPlugin,
  definePluginTool,
  pluginToolOutputSchema,
} from "@sentry/junior-plugin-api";
import { http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { MCP_AUTH_SESSION_TTL_MS } from "@/chat/mcp/auth-store";
import { OAUTH_STATE_TTL_MS } from "@/chat/oauth-flow";
import type { AgentPrompt } from "../../fixtures/ai-gateway";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import {
  SERVICE_ACCOUNT_MCP_CODE,
  SERVICE_ACCOUNT_MCP_URL,
  useServiceAccountMcpServer,
} from "../../fixtures/service-account-mcp";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
const DONE = "All set.";
const NO_RESULT = "No result provided";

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

// A provider that an Admin's service account connects: no sign-in.
const docsPlugin = defineJuniorPlugin({
  manifest: {
    name: "docs-mcp",
    displayName: "Docs",
    description: "Docs",
    mcp: {
      transport: "http",
      url: SERVICE_ACCOUNT_MCP_URL,
      allowedTools: ["search"],
    },
    accounts: { userOAuth: false, serviceAccount: { tools: ["search"] } },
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

  describe("tools-guardian:sign-in-wait-skips-later-calls", () => {
    it("runs no MCP call after the one that waits for a sign-in", async () => {
      useServiceAccountMcpServer();
      let docsCalls = 0;
      mswServer.use(
        http.post(SERVICE_ACCOUNT_MCP_URL, async ({ request }) => {
          const message = (await request.clone().json()) as {
            method?: string;
          };
          if (message.method === "tools/call") docsCalls += 1;
          return undefined;
        }),
      );
      const fixture = await createEngineFixture({
        engine,
        plugins: [budgetPlugin, docsPlugin],
      });
      await fixture.connectServiceAccount("docs-mcp", SERVICE_ACCOUNT_MCP_CODE);
      fixture.model.reply(
        batch([
          "searchMcpTools",
          { provider: "docs-mcp", intent: "search docs" },
        ]),
        batch(
          [
            "searchMcpTools",
            { provider: EVAL_MCP_AUTH_PROVIDER, intent: "look up the budget" },
          ],
          ["callMcpTool", { tool_name: "mcp__docs-mcp__search" }],
        ),
        DONE,
      );
      await fixture.mention({ text: "Find the budget docs.", ts: THREAD_TS });
      await fixture.drain();
      const links = slackApiOutbox.authorizationLinks(TEST_USER_ID);
      expect(links).toHaveLength(1);

      await fixture.approve(links[0]!);
      await fixture.drain();

      expect(docsCalls).toBe(0);
      const [, skipped] = toolResults(fixture.model.agentPrompts()[2]!);
      expect(skipped).toEqual([JSON.stringify(NO_RESULT), true]);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("runs no plugin call after the one that waits for a sign-in", async () => {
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

      expect(counter.runs.count).toBe(0);
      const [, skipped] = toolResults(fixture.model.agentPrompts()[1]!);
      expect(skipped).toEqual([JSON.stringify(NO_RESULT), true]);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });
  });
});
