// OAuth connections on each engine: once the person connects a plugin or an
// MCP provider, an expired access token is refreshed during a later Turn,
// with no new link.
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { toolResults } from "../../fixtures/agent-teams";
import { createEngineFixture, ENGINES } from "../../fixtures/engine";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_ORIGIN,
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
  expireEvalMcpAccessToken,
} from "../../msw/handlers/eval-mcp-auth";
import { EVAL_OAUTH_TOKEN_ENDPOINT } from "../../msw/handlers/eval-oauth";
import { mswServer } from "../../msw/server";

const THREAD_TS = "1712345.000100";
const ISSUES_URL = "https://example.com/api/issues";
// Past the provider's one-hour access token.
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

/** Records the grant type of each request to a token endpoint, in order. */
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

describe.each(ENGINES)("plugin OAuth on %s", { timeout: 60_000 }, (engine) => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
    vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
    vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
  });

  describe("tools-guardian:oauth-refresh-expired", () => {
    it("refreshes an expired access token in a later Turn without a new link", async () => {
      // What the provider got, in order.
      const requests: string[] = [];
      mswServer.use(
        recordGrants(EVAL_OAUTH_TOKEN_ENDPOINT, requests),
        http.get(ISSUES_URL, ({ request }) => {
          requests.push(`issues: ${request.headers.get("authorization")}`);
          return HttpResponse.json([]);
        }),
      );
      const fixture = await createEngineFixture({
        engine,
        plugins: [evalOAuthPlugin],
      });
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
      const fixture = await createEngineFixture({
        engine,
        plugins: [budgetPlugin],
      });
      const callBudget = call("callMcpTool", {
        tool_name: `mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo`,
        arguments: { query: "Q3" },
      });
      const searchBudget = call("searchMcpTools", {
        provider: EVAL_MCP_AUTH_PROVIDER,
        intent: "look up the budget",
      });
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

      // The MCP server keeps no clock: tell it that the token expired.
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
  });
});
