import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { signInRequestListSchema } from "@/api/schema";
import {
  createEngineFixture,
  OTHER_WEB_VIEWER_EMAIL,
  WEB_VIEWER_EMAIL,
} from "../../fixtures/engine";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
} from "../../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000100";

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

const listIssues = {
  text: "",
  toolCalls: [{ name: "evalOauth_issues", arguments: {} }],
};
const searchBudget = {
  text: "",
  toolCalls: [
    {
      name: "searchTools",
      arguments: {
        source: `mcp:${EVAL_MCP_AUTH_PROVIDER}`,
        intent: "look up the budget",
      },
    },
  ],
};

type Fixture = Awaited<ReturnType<typeof createEngineFixture>>;

async function signInRequests(fixture: Fixture, viewerEmail?: string) {
  const response = await fixture.webRequest(
    "/api/sign-in-requests",
    { method: "GET" },
    viewerEmail,
  );
  return signInRequestListSchema.parse(await response.json()).signInRequests;
}

describe("sign-in requests API", { timeout: 60_000 }, () => {
  beforeEach(() => {
    vi.stubEnv("JUNIOR_BASE_URL", "https://junior.example.test");
    vi.stubEnv("EVAL_OAUTH_CLIENT_ID", "eval-oauth-client");
    vi.stubEnv("EVAL_OAUTH_CLIENT_SECRET", "eval-oauth-secret");
  });

  it("lists the sign-ins that a person's Slack and web requests wait for, newest first, and no one else's", async () => {
    const fixture = await createEngineFixture({
      plugins: [budgetPlugin, evalOAuthPlugin],
    });
    fixture.model.reply(searchBudget, listIssues, listIssues);
    await fixture.linkSlackUser();
    const mine = await fixture.webMessage({ text: "Look up the budget." });
    await fixture.drain();
    await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
    await fixture.drain();
    const theirs = await fixture.webMessage({
      text: "List my issues.",
      viewerEmail: OTHER_WEB_VIEWER_EMAIL,
    });
    await fixture.drain();

    await expect(signInRequests(fixture, WEB_VIEWER_EMAIL)).resolves.toEqual([
      expect.objectContaining({
        kind: "plugin",
        provider: "eval-oauth",
        label: "Eval OAuth",
        threadId: fixture.threadId(THREAD_TS),
        threadTitle: "List my issues.",
      }),
      expect.objectContaining({
        kind: "mcp",
        provider: EVAL_MCP_AUTH_PROVIDER,
        label: "Eval Auth",
        threadId: mine,
        threadTitle: "Look up the budget.",
      }),
    ]);
    await expect(
      signInRequests(fixture, OTHER_WEB_VIEWER_EMAIL),
    ).resolves.toEqual([
      expect.objectContaining({ kind: "plugin", threadId: theirs }),
    ]);
  });

  it("names the Thread, and leaves out its request once the person leaves the Thread", async () => {
    const fixture = await createEngineFixture({ plugins: [evalOAuthPlugin] });
    fixture.model.reply(listIssues);
    const response = await fixture.webRequest("/api/threads", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        idempotencyKey: "titled",
        message: "List my issues.",
        title: "Open issues",
        visibility: "private",
      }),
    });
    const { threadId } = (await response.json()) as { threadId: string };
    await fixture.drain();
    await expect(signInRequests(fixture)).resolves.toEqual([
      expect.objectContaining({ threadId, threadTitle: "Open issues" }),
    ]);

    await fixture.webRequest(
      `/api/threads/${encodeURIComponent(threadId)}/participants/me`,
      { method: "DELETE" },
    );

    await expect(signInRequests(fixture)).resolves.toEqual([]);
  });
});
