import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toolResults } from "../fixtures/agent-teams";
import { createEngineFixture } from "../fixtures/engine";
import { evalOAuthPlugin } from "../fixtures/eval-oauth-plugin";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import {
  challengeEvalMcpScope,
  EVAL_MCP_AUTH_ORIGIN,
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
  EVAL_MCP_WRITE_SCOPE,
  expireEvalMcpAccessToken,
} from "../msw/handlers/eval-mcp-auth";
import { EVAL_OAUTH_TOKEN_ENDPOINT } from "../msw/handlers/eval-oauth";
import { mswServer } from "../msw/server";

const THREAD_TS = "1712345.000100";
const ISSUES_URL = "https://example.com/api/issues";
const TWO_HOURS_S = 2 * 60 * 60;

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

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});

const callBudget = call("executeTool", {
  tool_name: `mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo`,
  arguments: { query: "Q3" },
});
const searchBudget = call("searchTools", {
  source: `mcp:${EVAL_MCP_AUTH_PROVIDER}`,
  intent: "look up the budget",
});

function recordGrants(tokenEndpoint: string, grants: string[]) {
  return http.post(tokenEndpoint, async ({ request }) => {
    const params = new URLSearchParams(await request.clone().text());
    grants.push(`token: ${params.get("grant_type")}`);
    return undefined;
  });
}

const listIssues = {
  text: "",
  toolCalls: [{ name: "evalOauth_issues", arguments: {} }],
};

describe("plugin OAuth", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
    vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
    vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
  });

  describe("tools-guardian:oauth-refresh-expired", () => {
    it("refreshes an expired access token in a later Turn without a new link", async () => {
      const requests: string[] = [];
      mswServer.use(
        recordGrants(EVAL_OAUTH_TOKEN_ENDPOINT, requests),
        http.get(ISSUES_URL, ({ request }) => {
          requests.push(`issues: ${request.headers.get("authorization")}`);
          return HttpResponse.json([]);
        }),
      );
      const fixture = await createEngineFixture({ plugins: [evalOAuthPlugin] });
      fixture.model.reply(listIssues, "Listed.", listIssues, "Listed again.");

      await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
      await fixture.drain();
      const links = slackApiOutbox.authorizationLinks(TEST_USER_ID);
      expect(links).toHaveLength(1);
      await fixture.approve(links[0]!);
      await fixture.drain();

      await fixture.advanceTime(TWO_HOURS_S);
      await fixture.mention({
        text: "List them again.",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
      expect(requests).toEqual([
        "token: authorization_code",
        "token: refresh_token",
        "issues: Bearer eval-oauth-access-token",
      ]);
      const prompts = fixture.model.agentPrompts();
      expect(toolResults(prompts.at(-1))).toEqual(['{"status":200}']);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("Listed again.");
    });

    it("refreshes an expired MCP access token in a later Turn without a new link", async () => {
      const grants: string[] = [];
      mswServer.use(
        recordGrants(`${EVAL_MCP_AUTH_ORIGIN}/oauth/token`, grants),
      );
      mockGuardianModel(["allow", "allow"]);
      const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
      fixture.model.reply(
        searchBudget,
        searchBudget,
        callBudget,
        "Found it.",
        searchBudget,
        callBudget,
        "Found it again.",
      );

      await fixture.mention({ text: "Look up the budget.", ts: THREAD_TS });
      await fixture.drain();
      const links = slackApiOutbox.authorizationLinks(TEST_USER_ID);
      expect(links).toHaveLength(1);
      await fixture.approve(links[0]!);
      await fixture.drain();

      await fixture.advanceTime(TWO_HOURS_S);
      expireEvalMcpAccessToken();
      await fixture.mention({
        text: "Look it up again.",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(slackApiOutbox.authorizationLinks(TEST_USER_ID)).toHaveLength(1);
      expect(grants).toEqual([
        "token: authorization_code",
        "token: refresh_token",
      ]);
      expect(
        toolResults(fixture.model.agentPrompts().at(-1)).join("\n"),
      ).toContain("$150,000");
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("Found it again.");
    });

    it("sends a link when a tool call needs more scope, and refreshes the new token in a later Turn without another link", async () => {
      challengeEvalMcpScope(({ granted, method }) =>
        method === "tools/call" && !granted.includes(EVAL_MCP_WRITE_SCOPE)
          ? EVAL_MCP_WRITE_SCOPE
          : undefined,
      );
      const grants: string[] = [];
      mswServer.use(
        recordGrants(`${EVAL_MCP_AUTH_ORIGIN}/oauth/token`, grants),
      );
      mockGuardianModel(["allow", "allow", "allow"]);
      const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
      const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);
      fixture.model.reply(
        searchBudget,
        searchBudget,
        callBudget,
        callBudget,
        "Found it.",
        callBudget,
        "Found it again.",
      );
      await fixture.mention({ text: "Look up the budget.", ts: THREAD_TS });
      await fixture.drain();
      await fixture.approve(links().at(-1)!);
      await fixture.drain();

      expect(links()).toHaveLength(2);
      const opened = await fixture.openLink(links()[1]!);
      expect(
        new URL(opened.providerUrl).searchParams.get("scope")?.split(" "),
      ).toContain(EVAL_MCP_WRITE_SCOPE);
      await fixture.finishSignIn(opened);
      await fixture.drain();
      expect(
        toolResults(fixture.model.agentPrompts().at(-1)).join("\n"),
      ).toContain("$150,000");
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("Found it.");

      expireEvalMcpAccessToken();
      await fixture.mention({
        text: "Look it up again.",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(links()).toHaveLength(2);
      expect(grants).toEqual([
        "token: authorization_code",
        "token: authorization_code",
        "token: refresh_token",
      ]);
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe("Found it again.");
    });
  });
});
