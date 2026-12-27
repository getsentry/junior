import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import {
  signInRequestListSchema,
  startConnectionResponseSchema,
} from "@/api/schema";
import { recordThreadParticipant } from "@/db/thread-participants";
import { threadPendingMessagesReportSchema } from "@/threads/schema/pending-messages";
import { setModelReplies } from "../../fixtures/ai-emulator";
import {
  createEngineFixture,
  OTHER_WEB_VIEWER_EMAIL,
  WEB_VIEWER_EMAIL,
} from "../../fixtures/engine";
import { evalOAuthPlugin } from "../../fixtures/eval-oauth-plugin";
import { mockGuardianModel } from "../../fixtures/guardian-model";
import { openSignInLink } from "../../fixtures/oauth-gateway";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { TEST_USER_ID } from "../../fixtures/slack/factories/ids";
import { linkSlackUser } from "../../fixtures/slack-user";
import { resetTestEnv } from "../../fixtures/stub-env";
import { ACTOR } from "../../fixtures/turn-harness";
import {
  bash,
  bashCallReply,
  createSignInHarness,
  PROVIDER,
  resetSignInTest,
} from "../../fixtures/turn-sign-in";
import { signedInViewer } from "../../fixtures/user";
import { signedInJuniorApi } from "../../fixtures/viewer-api";
import {
  EVAL_MCP_AUTH_PROVIDER,
  EVAL_MCP_SERVER_URL,
  grantOnlyEvalMcpReadScope,
  nameEvalMcpMetadataOnlyInChallenge,
  requireEvalMcpWriteScope,
} from "../../msw/handlers/eval-mcp-auth";

const THREAD_TS = "1712345.000100";
const OTHER_THREAD_TS = "1712345.000500";
const DONE = "No open issues.";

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
const callBudget = {
  text: "",
  toolCalls: [
    {
      name: "executeTool",
      arguments: {
        tool_name: `mcp__${EVAL_MCP_AUTH_PROVIDER}__budget-echo`,
        arguments: { query: "Q3" },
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

const connectPath = ({
  turnId,
  kind,
  provider,
}: Pick<
  Awaited<ReturnType<typeof signInRequests>>[number],
  "turnId" | "kind" | "provider"
>) => `/api/sign-in-requests/${turnId}/${kind}/${provider}`;

async function connect(fixture: Fixture, threadId: string): Promise<string> {
  const request = (await signInRequests(fixture)).find(
    (each) => each.threadId === threadId,
  );
  const response = await fixture.webRequest(connectPath(request!), {
    method: "POST",
  });
  return startConnectionResponseSchema.parse(await response.json())
    .authorizationUrl;
}

const slackLinks = () => slackApiOutbox.authorizationLinks(TEST_USER_ID);

async function connectFromHarness(scope?: string) {
  const app = await resetSignInTest();
  onTestFinished(() => resetTestEnv());
  const authorization = {
    type: "oauth",
    provider: PROVIDER,
    ...(scope ? { scope } : undefined),
  };
  const harness = await createSignInHarness(app, () => ({
    ...bash,
    execute: async () => ({
      content: [{ type: "text", text: "401 Unauthorized" }],
      details: {
        auth_required: {
          provider: PROVIDER,
          grant: { name: "default", access: "read" },
          authorization,
          createdAtMs: Date.now(),
        },
      },
    }),
  }));
  await linkSlackUser(app, WEB_VIEWER_EMAIL, ACTOR.userId);
  await setModelReplies([bashCallReply()]);
  const { turnId } = await harness.send({ text: "List my issues." });
  await harness.runUntilIdle();
  await recordThreadParticipant(app.sql, {
    actorIdentityId: `identity:${ACTOR.userId}`,
    threadId: harness.threadId,
    atMs: Date.now(),
  });
  const api = await signedInJuniorApi(app, WEB_VIEWER_EMAIL);
  const response = await api.request(
    connectPath({ turnId, kind: "plugin", provider: PROVIDER }),
    { method: "POST" },
  );
  const { authorizationUrl } = startConnectionResponseSchema.parse(
    await response.json(),
  );
  return { app, link: authorizationUrl };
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

  it("names the Thread, and neither lists nor starts its sign-in once the person leaves the Thread", async () => {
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
    const [request] = await signInRequests(fixture);
    expect(request).toMatchObject({ threadId, threadTitle: "Open issues" });

    await fixture.webRequest(
      `/api/threads/${encodeURIComponent(threadId)}/participants/me`,
      { method: "DELETE" },
    );

    await expect(signInRequests(fixture)).resolves.toEqual([]);
    await expect(
      fixture.webRequest(connectPath(request!), { method: "POST" }),
    ).rejects.toThrow("returned 404");
  });

  it("continues the waiting Slack Thread after a sign-in that starts from Settings", async () => {
    const fixture = await createEngineFixture({ plugins: [evalOAuthPlugin] });
    await fixture.linkSlackUser();
    fixture.model.reply(listIssues, listIssues, DONE);
    await fixture.mention({ text: "List my issues.", ts: THREAD_TS });
    await fixture.drain();

    const link = await connect(fixture, fixture.threadId(THREAD_TS));
    const page = await fixture.finishSignIn(await fixture.openLink(link));
    await fixture.drain();

    expect(await page.text()).toContain(
      "Your request is being processed in Slack.",
    );
    expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    expect(slackLinks()).toHaveLength(1);
    await expect(signInRequests(fixture)).resolves.toEqual([]);
  });

  it("continues only the Thread of the chosen request, and lets the person connect the next one", async () => {
    const fixture = await createEngineFixture({ plugins: [evalOAuthPlugin] });
    await fixture.linkSlackUser();
    fixture.model.reply(listIssues, listIssues);
    const threads = [THREAD_TS, OTHER_THREAD_TS];
    for (const ts of threads) {
      await fixture.mention({ text: "List my issues.", ts });
      await fixture.drain();
    }
    const waitingThreads = async () =>
      (await signInRequests(fixture)).map(({ threadId }) => threadId);

    fixture.model.reply(listIssues, DONE);
    await fixture.approve(await connect(fixture, fixture.threadId(THREAD_TS)));
    await fixture.drain();

    expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    await expect(waitingThreads()).resolves.toEqual([
      fixture.threadId(OTHER_THREAD_TS),
    ]);

    fixture.model.reply(listIssues, DONE);
    await fixture.approve(
      await connect(fixture, fixture.threadId(OTHER_THREAD_TS)),
    );
    await fixture.drain();

    expect(fixture.slackPosts(OTHER_THREAD_TS).at(-1)).toBe(DONE);
    await expect(waitingThreads()).resolves.toEqual([]);
  });

  it("continues each waiting MCP Thread, also once the account has tokens", async () => {
    const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
    await fixture.linkSlackUser();
    fixture.model.reply(searchBudget, searchBudget);
    const threads = [THREAD_TS, OTHER_THREAD_TS];
    for (const ts of threads) {
      await fixture.mention({ text: "Look up the budget.", ts });
      await fixture.drain();
    }

    for (const ts of threads) {
      fixture.model.reply(searchBudget, DONE);
      await fixture.approve(await connect(fixture, fixture.threadId(ts)));
      await fixture.drain();
      expect(fixture.slackPosts(ts).at(-1)).toBe(DONE);
    }

    await expect(signInRequests(fixture)).resolves.toEqual([]);
  });

  it("asks an MCP server for the same scope as the Thread's link", async () => {
    const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
    await fixture.linkSlackUser();
    fixture.model.reply(searchBudget);
    await fixture.mention({ text: "Look up the budget.", ts: THREAD_TS });
    await fixture.drain();
    const scope = async (link: string) =>
      new URL((await fixture.openLink(link)).providerUrl).searchParams.get(
        "scope",
      );

    const link = await connect(fixture, fixture.threadId(THREAD_TS));

    await expect(scope(link)).resolves.toBe(await scope(slackLinks()[0]!));
  });

  it("ends the Turn with no further link when an MCP sign-in from Settings does not give the scope", async () => {
    requireEvalMcpWriteScope();
    grantOnlyEvalMcpReadScope();
    const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
    await fixture.linkSlackUser();
    mockGuardianModel(["allow", "allow"]);
    fixture.model.reply(
      searchBudget,
      searchBudget,
      callBudget,
      callBudget,
      DONE,
    );
    await fixture.mention({ text: "Look up the budget.", ts: THREAD_TS });
    await fixture.drain();
    await fixture.approve(slackLinks()[0]!);
    await fixture.drain();
    expect(slackLinks()).toHaveLength(2);

    await fixture.approve(await connect(fixture, fixture.threadId(THREAD_TS)));
    await fixture.drain();

    expect(slackLinks()).toHaveLength(2);
    expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    await expect(signInRequests(fixture)).resolves.toEqual([]);
  });

  it("refuses an older MCP sign-in from Settings once the Thread asks for more scope, and lets the person connect again", async () => {
    requireEvalMcpWriteScope();
    const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
    await fixture.linkSlackUser();
    mockGuardianModel(["allow", "allow"]);
    fixture.model.reply(
      searchBudget,
      searchBudget,
      callBudget,
      callBudget,
      DONE,
    );
    const threadId = fixture.threadId(THREAD_TS);
    await fixture.mention({ text: "Look up the budget.", ts: THREAD_TS });
    await fixture.drain();
    const older = await fixture.openLink(await connect(fixture, threadId));
    await fixture.approve(slackLinks()[0]!);
    await fixture.drain();

    const page = await fixture.finishSignIn(older);
    await fixture.drain();

    expect(page.status).toBe(400);
    await expect(signInRequests(fixture)).resolves.toHaveLength(1);

    await fixture.approve(await connect(fixture, threadId));
    await fixture.drain();
    expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    await expect(signInRequests(fixture)).resolves.toEqual([]);
  });

  it("connects after a cancelled sign-in when the MCP server names its metadata only in the 401 response", async () => {
    nameEvalMcpMetadataOnlyInChallenge();
    const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
    await fixture.linkSlackUser();
    fixture.model.reply(searchBudget, searchBudget, DONE);
    const threadId = fixture.threadId(THREAD_TS);
    await fixture.mention({ text: "Look up the budget.", ts: THREAD_TS });
    await fixture.drain();
    const { cookie, providerUrl } = await fixture.openLink(
      await connect(fixture, threadId),
    );
    const authorization = new URL(providerUrl).searchParams;
    const cancelled = new URL(authorization.get("redirect_uri")!);
    cancelled.searchParams.set("error", "access_denied");
    cancelled.searchParams.set("state", authorization.get("state")!);
    await fixture.request(cancelled.toString(), { headers: { cookie } });

    await fixture.approve(await connect(fixture, threadId));
    await fixture.drain();

    expect(fixture.slackPosts(THREAD_TS).at(-1)).toBe(DONE);
    await expect(signInRequests(fixture)).resolves.toEqual([]);
  });

  it("leaves the MCP link in the Thread as it was when the person starts a sign-in from Settings", async () => {
    const fixture = await createEngineFixture({ plugins: [budgetPlugin] });
    fixture.model.reply(searchBudget, searchBudget, searchBudget, DONE);
    const threadId = await fixture.webMessage({ text: "Look up the budget." });
    await fixture.drain();
    const threadLink = async () => {
      const response = await fixture.webRequest(
        `/api/threads/${encodeURIComponent(threadId)}/queued-messages`,
        { method: "GET" },
      );
      return threadPendingMessagesReportSchema.parse(await response.json())
        .authorizations![0]!.authorizationUrl;
    };
    const link = await threadLink();

    await connect(fixture, threadId);
    await fixture.webMessage({ text: "Try again.", threadId });
    await fixture.drain();

    expect(await threadLink()).toBe(link);
    await fixture.approve(link);
    await fixture.drain();
    await expect(signInRequests(fixture)).resolves.toEqual([]);
  });

  it("sends the person back to the web Thread after an MCP sign-in from Settings", async () => {
    vi.stubEnv("GOOGLE_CLIENT_ID", "google-client-id");
    vi.stubEnv("GOOGLE_CLIENT_SECRET", "google-client-secret");
    const fixture = await createEngineFixture({
      plugins: [budgetPlugin],
      dashboardUrl: "https://junior.example.test",
    });
    fixture.model.reply(searchBudget, searchBudget, DONE);
    const threadId = await fixture.webMessage({ text: "Look up the budget." });
    await fixture.drain();

    const link = await connect(fixture, threadId);
    const page = await fixture.finishSignIn(await fixture.openLink(link));
    await fixture.drain();

    expect(await page.text()).toContain(
      `/conversations/${encodeURIComponent(threadId)}`,
    );
  });

  it("starts a sign-in only for the person whose request waits", async () => {
    const fixture = await createEngineFixture({ plugins: [evalOAuthPlugin] });
    fixture.model.reply(listIssues);
    await fixture.webMessage({ text: "List my issues." });
    await fixture.drain();
    const [request] = await signInRequests(fixture);
    const post = { method: "POST" };

    await expect(
      fixture.webRequest(connectPath(request!), post, OTHER_WEB_VIEWER_EMAIL),
    ).rejects.toThrow("returned 404");
    await expect(
      fixture.webRequest(
        connectPath({ ...request!, provider: "other-provider" }),
        post,
      ),
    ).rejects.toThrow("returned 404");
  });

  it("continues the waiting web Thread after a sign-in that starts from Settings", async () => {
    const fixture = await createEngineFixture({ plugins: [evalOAuthPlugin] });
    fixture.model.reply(listIssues, listIssues, DONE);
    const threadId = await fixture.webMessage({ text: "List my issues." });
    await fixture.drain();

    const link = await connect(fixture, threadId);
    const page = await fixture.finishSignIn(await fixture.openLink(link));
    await fixture.drain();

    expect(await page.text()).toContain("Your request is continuing in");
    await expect(signInRequests(fixture)).resolves.toEqual([]);
  });

  it("gives a link that only its owner can open among signed-in people", async () => {
    const { app, link } = await connectFromHarness();
    const open = async (email: string) =>
      await openSignInLink(app, link, await signedInViewer(app, email));

    await expect(open(OTHER_WEB_VIEWER_EMAIL)).rejects.toThrow("returned 403");
    await expect(open(WEB_VIEWER_EMAIL)).resolves.toBeDefined();
  });

  it("asks the provider for the scope that the waiting request needs", async () => {
    const { app, link } = await connectFromHarness("read write");

    const { providerUrl } = await openSignInLink(app, link);

    expect(new URL(providerUrl).searchParams.get("scope")).toBe("read write");
  });
});
