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
  rejectEvalMcpClient,
  requireEvalMcpWriteScope,
} from "../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000100";
const SECOND_TS = "1712345.000500";
const DONE = "All set.";
const ASK = "Look up the Q3 budget.";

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

async function budgetFixture() {
  const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
  const links = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);
  const approveLatest = async () => {
    await fixture.approve(links().at(-1)!);
    await fixture.drain();
  };
  return { fixture, links, approveLatest };
}

describe("MCP step-up sign-in", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  describe("tools-guardian:mcp-step-up-keeps-tokens", () => {
    it.each([
      ["the code expired", () => undefined],
      ["the server rejects Junior's client", rejectEvalMcpClient],
    ])(
      "keeps the account's tokens when a step-up sign-in fails because %s",
      async (_, failExchange) => {
        requireEvalMcpWriteScope();
        issueNoEvalMcpRefreshTokens();
        const { fixture, links, approveLatest } = await budgetFixture();
        mockGuardianModel(["allow", "allow", "allow"]);
        fixture.model.reply(
          searchBudget,
          searchBudget,
          callBudget,
          callBudget,
          DONE,
        );
        await fixture.mention({ text: ASK, ts: THREAD_TS });
        await fixture.drain();
        await approveLatest();
        expect(links()).toHaveLength(2);

        const opened = await fixture.openLink(links()[1]!);
        const approval = await fetch(opened.providerUrl, {
          redirect: "manual",
        });
        const callback = new URL(approval.headers.get("location")!);
        callback.searchParams.set("code", "expired-code");
        failExchange();
        const failed = await fixture.request(callback.toString(), {
          headers: { cookie: opened.cookie },
        });
        expect(failed.ok).toBe(false);
        requireEvalMcpWriteScope(false);

        await fixture.mention({ text: ASK, ts: SECOND_TS });
        await fixture.drain();
        expect(links()).toHaveLength(2);
        expect(fixture.slackPosts(SECOND_TS).at(-1)).toBe(DONE);
      },
    );
  });
});
