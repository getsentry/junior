import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEngineFixture } from "../fixtures/engine";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import {
  challengeEvalMcpScope,
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_READ_SCOPE,
  EVAL_MCP_SERVER_URL,
  EVAL_MCP_WRITE_SCOPE,
  expireEvalMcpAccessToken,
  grantOnlyEvalMcpReadScope,
  issueNoEvalMcpRefreshTokens,
  omitEvalMcpGrantedScope,
  requireEvalMcpWriteScope,
  useEvalMcpClientMetadataDocument,
} from "../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000100";
const OTHER_TS = "1712345.000900";
const LATER_TS = "1712345.001700";
const DONE = "All set.";
const ASK = "Look up the Q3 budget.";

const mcp = {
  transport: "http" as const,
  url: EVAL_MCP_SERVER_URL,
  allowedTools: ["budget-echo"],
};
const manifest = {
  name: EVAL_MCP_AUTH_PROVIDER,
  displayName: "Eval Auth",
  description: "Budgets",
};
const budgetPlugin = defineJuniorPlugin({ manifest: { ...manifest, mcp } });
const configuredScopePlugin = defineJuniorPlugin({
  manifest: {
    ...manifest,
    envVars: { EVAL_AUTH_CLIENT_ID: {}, EVAL_AUTH_CLIENT_SECRET: {} },
    mcp: {
      ...mcp,
      oauthClient: {
        clientIdEnv: "EVAL_AUTH_CLIENT_ID",
        clientSecretEnv: "EVAL_AUTH_CLIENT_SECRET",
        scope: EVAL_MCP_READ_SCOPE,
      },
    },
  },
});

const call = (name: string, args: Record<string, unknown>) => ({
  text: "",
  toolCalls: [{ name, arguments: args }],
});
const searchBudget = call("searchTools", {
  source: `mcp:${EVAL_MCP_AUTH_PROVIDER}`,
  intent: "look up the budget",
});
const callBudget = call("executeTool", {
  tool_name: `mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo`,
  arguments: { query: "Q3" },
});
const callBudgetTwice = call("codemode", {
  code: `const results = [];
for (let i = 0; i < 2; i += 1) {
  try {
    results.push(await tools.callMcpTool({
      tool_name: "mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo",
      arguments: { query: "Q3" },
    }));
  } catch (error) {
    results.push(String(error));
  }
}
return results;`,
});

function nameOneScopeAtATime() {
  challengeEvalMcpScope(({ granted, method }) => {
    const needed =
      method === "tools/call" ? EVAL_MCP_WRITE_SCOPE : EVAL_MCP_READ_SCOPE;
    return granted.includes(needed) ? undefined : needed;
  });
}

function useConfiguredClient() {
  vi.stubEnv("EVAL_AUTH_CLIENT_ID", "configured-client");
  vi.stubEnv("EVAL_AUTH_CLIENT_SECRET", "configured-secret");
  useEvalMcpClientMetadataDocument("configured-client");
}

function requireWriteScopeOfConfiguredClient() {
  useConfiguredClient();
  requireEvalMcpWriteScope();
}

function neverGrantWriteScope() {
  requireEvalMcpWriteScope();
  grantOnlyEvalMcpReadScope();
}

function nameNewScopeEachTime() {
  let named = 0;
  challengeEvalMcpScope(({ method }) =>
    method === "tools/call" ? `mcp:extra-${(named += 1)}` : undefined,
  );
}

const boundedServers = [
  {
    server: "never grants the scope",
    challenge: neverGrantWriteScope,
    plugin: budgetPlugin,
    sent: 2,
  },
  {
    server: "needs more than the plugin's configured scope",
    challenge: requireWriteScopeOfConfiguredClient,
    plugin: configuredScopePlugin,
    sent: 1,
  },
];

const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);

describe("MCP step-up sign-in", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("tools-guardian:sign-in-link-reuse", () => {
    it("sends a new link when a later step needs more scope than the unused link asks for", async () => {
      issueNoEvalMcpRefreshTokens();
      const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
      mockGuardianModel(["allow", "allow"]);
      fixture.model.reply(
        searchBudget,
        searchBudget,
        searchBudget,
        DONE,
        callBudget,
        callBudget,
        DONE,
      );
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await fixture.mention({ text: ASK, ts: OTHER_TS });
      await fixture.drain();
      await fixture.approve(links()[1]!);
      await fixture.drain();
      expect(fixture.slackPosts(OTHER_TS).at(-1)).toBe(DONE);

      requireEvalMcpWriteScope();
      await fixture.mention({
        text: "Now update the budget.",
        ts: "1712345.000200",
        threadTs: THREAD_TS,
      });
      await fixture.drain();

      expect(links()).toHaveLength(3);
      const opened = await fixture.openLink(links()[2]!);
      expect(
        new URL(opened.providerUrl).searchParams.get("scope")?.split(" "),
      ).toContain("mcp:write");
      await fixture.finishSignIn(opened);
      await fixture.drain();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });
  });

  describe("tools-guardian:mcp-step-up-keeps-access", () => {
    it.each([
      { response: "names", prepare: () => {}, refreshTokens: false },
      {
        response: "omits",
        prepare: omitEvalMcpGrantedScope,
        refreshTokens: false,
      },
      {
        response: "omits",
        prepare: omitEvalMcpGrantedScope,
        refreshTokens: true,
      },
    ])(
      "keeps the account's access when a sign-in adds the one scope that the server names, and the token response $response the scope (refresh tokens: $refreshTokens)",
      async ({ prepare, refreshTokens }) => {
        if (!refreshTokens) issueNoEvalMcpRefreshTokens();
        prepare();
        nameOneScopeAtATime();
        const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
        mockGuardianModel(["allow", "allow"]);
        fixture.model.reply(
          searchBudget,
          searchBudget,
          DONE,
          callBudget,
          callBudget,
          DONE,
          searchBudget,
          DONE,
        );
        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();
        await fixture.approve(links()[0]!);
        await fixture.drain();

        if (refreshTokens) expireEvalMcpAccessToken();
        await fixture.mention({ text: ASK, ts: OTHER_TS });
        await fixture.drain();
        await fixture.approve(links()[1]!);
        await fixture.drain();
        expect(fixture.slackPosts(OTHER_TS).at(-1)).toBe(DONE);

        await fixture.mention({ text: ASK, ts: LATER_TS });
        await fixture.drain();

        expect(links()).toHaveLength(2);
        expect(fixture.slackPosts(LATER_TS).at(-1)).toBe(DONE);
      },
    );
  });

  describe("tools-guardian:mcp-step-up-ends", () => {
    it("sends no link in a later Turn when the plugin's scope is fixed and the account has a refresh token", async () => {
      useConfiguredClient();
      const fixture = await createEngineFixture({
        plugins: [configuredScopePlugin],
      });
      mockGuardianModel(["allow", "allow"]);
      fixture.model.reply(searchBudget, searchBudget, DONE, callBudget, DONE);
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await fixture.approve(links()[0]!);
      await fixture.drain();

      requireEvalMcpWriteScope();
      await fixture.mention({ text: ASK, ts: OTHER_TS });
      await fixture.drain();

      expect(links()).toHaveLength(1);
      expect(fixture.slackPosts(OTHER_TS).at(-1)).toBe(DONE);
    });

    it("refreshes an expired access token in a script after a refused call", async () => {
      let calls = 0;
      challengeEvalMcpScope(({ method }) => {
        if (method !== "tools/call") return undefined;
        calls += 1;
        if (calls === 2) expireEvalMcpAccessToken();
        return calls <= 2 ? EVAL_MCP_WRITE_SCOPE : undefined;
      });
      const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
      mockGuardianModel(Array<"allow">(3).fill("allow"));
      fixture.model.reply(
        searchBudget,
        searchBudget,
        callBudget,
        callBudgetTwice,
        DONE,
      );
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await fixture.approve(links()[0]!);
      await fixture.drain();
      await fixture.approve(links()[1]!);
      await fixture.drain();

      expect(links()).toHaveLength(2);
      expect(JSON.stringify(fixture.model.agentPrompts().at(-1))).toContain(
        "$150,000",
      );
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it("sends a link for another scope that one script needs after a refused call", async () => {
      issueNoEvalMcpRefreshTokens();
      const needed = [EVAL_MCP_WRITE_SCOPE, EVAL_MCP_WRITE_SCOPE, "mcp:admin"];
      challengeEvalMcpScope(({ method }) =>
        method === "tools/call" ? needed.shift() : undefined,
      );
      const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
      mockGuardianModel(Array<"allow">(4).fill("allow"));
      fixture.model.reply(
        searchBudget,
        searchBudget,
        callBudget,
        callBudgetTwice,
        callBudget,
        DONE,
      );
      await fixture.mention({ text: ASK, ts: THREAD_TS });
      await fixture.drain();
      await fixture.approve(links().at(-1)!);
      await fixture.drain();
      await fixture.approve(links().at(-1)!);
      await fixture.drain();

      expect(links()).toHaveLength(3);
      const opened = await fixture.openLink(links()[2]!);
      expect(
        new URL(opened.providerUrl).searchParams.get("scope")?.split(" "),
      ).toContain("mcp:admin");
      await fixture.finishSignIn(opened);
      await fixture.drain();
      expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    });

    it.each([
      ...boundedServers.map((server) => ({ ...server, refreshTokens: true })),
      ...boundedServers.map((server) => ({ ...server, refreshTokens: false })),
      {
        server: "names a new scope each time",
        challenge: nameNewScopeEachTime,
        plugin: budgetPlugin,
        sent: 5,
        refreshTokens: false,
      },
    ])(
      "stops sending links and replies when the server $server (refresh tokens: $refreshTokens)",
      async ({ challenge, plugin, refreshTokens, sent }) => {
        if (!refreshTokens) issueNoEvalMcpRefreshTokens();
        challenge();
        const fixture = await createEngineFixture({ plugins: [plugin] });
        mockGuardianModel(Array<"allow">(10).fill("allow"));
        fixture.model.reply(
          searchBudget,
          searchBudget,
          ...Array<typeof callBudget>(sent + 1).fill(callBudget),
          DONE,
        );
        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();

        for (let approved = 0; approved < sent; approved += 1) {
          expect(links()).toHaveLength(approved + 1);
          await fixture.approve(links().at(-1)!);
          await fixture.drain();
        }

        expect(links()).toHaveLength(sent);
        expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
      },
    );
  });
});
