import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEngineFixture } from "../fixtures/engine";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
  issueNoEvalMcpRefreshTokens,
  requireEvalMcpWriteScope,
} from "../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000100";
const OTHER_TS = "1712345.000900";
const DONE = "All set.";
const ASK = "Look up the Q3 budget & <draft>.";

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
const searchBudget = call("searchMcpTools", {
  provider: EVAL_MCP_AUTH_PROVIDER,
  intent: "look up the budget",
});
const callBudget = call("callMcpTool", {
  tool_name: `mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo`,
  arguments: { query: "Q3" },
});

describe("MCP sign-in link scope", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("tools-guardian:sign-in-link-reuse", () => {
    it("sends a new link when a later step needs more scope than the unused link asks for", async () => {
      issueNoEvalMcpRefreshTokens();
      const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
      const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);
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
      await fixture.approve(links().at(-1)!);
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
});
