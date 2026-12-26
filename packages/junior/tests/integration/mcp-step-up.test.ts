import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { delay, http } from "msw";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createEngineFixture } from "../fixtures/engine";
import { mockGuardianModel } from "../fixtures/guardian-model";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../fixtures/slack/factories/ids";
import {
  EVAL_MCP_AUTH_ORIGIN,
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
  evalMcpInsufficientScopeResponse,
  expireEvalMcpAccessToken,
  requireEvalMcpWriteScope,
  requireEvalMcpWriteScopeFor,
} from "../msw/handlers/eval-mcp-auth";
import { mswServer } from "../msw/server";

const THREAD_TS = "1712345.000100";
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

function recordGrants(grants: string[]) {
  return http.post(
    `${EVAL_MCP_AUTH_ORIGIN}/oauth/token`,
    async ({ request }) => {
      const params = new URLSearchParams(await request.clone().text());
      grants.push(params.get("grant_type")!);
      return undefined;
    },
  );
}

function untilAborted(signal: AbortSignal): Promise<void> {
  return new Promise((resolve) =>
    signal.addEventListener("abort", () => resolve(), { once: true }),
  );
}

describe("MCP step-up sign-in", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
  });

  it("sends the new link when another response from the server comes between the tool call's 403 and the token read", async () => {
    requireEvalMcpWriteScopeFor("tools/call");
    const grants: string[] = [];
    let releaseStream!: () => void;
    const streamReleased = new Promise<void>((resolve) => {
      releaseStream = resolve;
    });
    let stepUpSent = false;
    mswServer.use(
      recordGrants(grants),
      http.get(EVAL_MCP_SERVER_URL, async ({ request }) => {
        await Promise.race([streamReleased, untilAborted(request.signal)]);
        return undefined;
      }),
      http.post(EVAL_MCP_SERVER_URL, async ({ request }) => {
        const message = (await request.clone().json()) as { method?: string };
        if (message.method !== "tools/call" || stepUpSent) return undefined;
        stepUpSent = true;
        const body = new ReadableStream({
          async start(controller) {
            releaseStream();
            await delay(100);
            controller.close();
          },
        });
        return evalMcpInsufficientScopeResponse(body);
      }),
    );
    const { fixture, links, approveLatest } = await budgetFixture();
    mockGuardianModel(["allow", "allow", "allow"]);
    fixture.model.reply(callBudget, callBudget, callBudget, DONE);
    await fixture.mention({ text: ASK, ts: THREAD_TS });
    await fixture.drain();

    await approveLatest();

    expect(stepUpSent).toBe(true);
    expect(grants).toEqual(["authorization_code"]);
    expect(links()).toHaveLength(2);
    const opened = await fixture.openLink(links()[1]!);
    expect(
      new URL(opened.providerUrl).searchParams.get("scope")?.split(" "),
    ).toContain("mcp:write");
    await fixture.finishSignIn(opened);
    await fixture.drain();
    expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
  });

  it("refreshes an expired token in a later Turn after a step-up, without a new link", async () => {
    requireEvalMcpWriteScope();
    const grants: string[] = [];
    mswServer.use(recordGrants(grants));
    const { fixture, links, approveLatest } = await budgetFixture();
    mockGuardianModel(["allow", "allow"]);
    fixture.model.reply(
      searchBudget,
      searchBudget,
      callBudget,
      DONE,
      callBudget,
      DONE,
    );
    await fixture.mention({ text: ASK, ts: THREAD_TS });
    await fixture.drain();
    await approveLatest();
    await approveLatest();
    expect(links()).toHaveLength(2);
    expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);

    expireEvalMcpAccessToken();
    await fixture.mention({
      text: "Check the budget again.",
      ts: "1712345.000200",
      threadTs: THREAD_TS,
    });
    await fixture.drain();

    expect(links()).toHaveLength(2);
    expect(grants).toEqual([
      "authorization_code",
      "authorization_code",
      "refresh_token",
    ]);
    expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
  });
});
