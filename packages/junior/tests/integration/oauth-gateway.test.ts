import { createEngineContext } from "@/turn-steps/engine-context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AppContext } from "@/app/context";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { startOAuthFlow } from "@/chat/oauth-flow";
import { findUserByEmail } from "@/chat/plugins/viewer";
import { GET as handleOAuthCallback } from "@/handlers/oauth-callback";
import { GET as openGatewayLink } from "@/handlers/oauth-gateway";
import { createEvalProviderAccountApp } from "../fixtures/eval-provider-account";
import { testWaitUntil } from "../fixtures/oauth-callback-after-harness";
import { openOAuthLink } from "../fixtures/oauth-gateway";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { seedLinkedPerson } from "../fixtures/slack-user";
import { resetTestEnv } from "../fixtures/stub-env";
import { EVAL_OAUTH_CODE } from "../msw/handlers/eval-oauth";
import { resetSlackApiMockState } from "../msw/handlers/slack-api";

const OWNER = "U0OWNER";

async function sendLink(app: AppContext): Promise<string> {
  const started = await startOAuthFlow(app, "eval-oauth", {
    actorId: OWNER,
    actor: { platform: "slack", teamId: "T0TEST", userId: OWNER },
    channelId: "C0TEST",
    threadTs: "1700000000.000100",
  });
  expect(started).toMatchObject({ ok: true });
  const link = slackApiOutbox.authorizationLinks(OWNER).at(-1);
  if (!link) throw new Error("No sign-in link was sent");
  return link;
}

function open(app: AppContext, link: string, cookie?: string) {
  return openGatewayLink(
    app,
    new Request(link, cookie ? { headers: { cookie } } : undefined),
    new URL(link).pathname.split("/").at(-1) ?? "",
    { botName: app.config.bot.name, signedInUser: undefined },
  );
}

async function openSignedIn(app: AppContext, link: string, email: string) {
  return await openGatewayLink(
    app,
    new Request(link),
    new URL(link).pathname.split("/").at(-1) ?? "",
    {
      botName: app.config.bot.name,
      signedInUser: await findUserByEmail(app, email),
    },
  );
}

async function finish(app: AppContext, state: string, cookie?: string) {
  return await handleOAuthCallback(
    app,
    new Request(
      `https://junior.example.com/api/oauth/callback/eval-oauth?state=${state}&code=${EVAL_OAUTH_CODE}`,
      cookie ? { headers: { cookie } } : undefined,
    ),
    "eval-oauth",
    testWaitUntil,
    {
      botName: app.config.bot.name,
      callback: "gateway",
      catalog: app.catalog,
      engineCtx: createEngineContext(app),
    },
  );
}

describe("oauth gateway", () => {
  beforeEach(() => {
    resetSlackApiMockState();
    resetTestEnv({
      EVAL_OAUTH_CLIENT_ID: "eval-oauth-client",
      EVAL_OAUTH_CLIENT_SECRET: "eval-oauth-secret",
      JUNIOR_BASE_URL: "https://junior.example.com",
    });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("connects the account in the browser that opened the link", async () => {
    const app = await createEvalProviderAccountApp({ id: "eval-account-1" });
    const link = await sendLink(app);
    expect(link).toMatch(/^https:\/\/junior\.example\.com\/_junior\/connect\//);

    const opened = await openOAuthLink(app, link);
    expect(new URL(opened.providerUrl).pathname).toBe(
      "/junior-eval-oauth/oauth/authorize",
    );
    const response = await finish(app, opened.state, opened.cookie);

    expect(response.status).toBe(200);
    await expect(
      createUserTokenStore(app).get(OWNER, "eval-oauth"),
    ).resolves.toMatchObject({ accessToken: "eval-oauth-access-token" });
  });

  it("refuses a callback from another browser and keeps the link usable", async () => {
    const app = await createEvalProviderAccountApp({ id: "eval-account-1" });
    const opened = await openOAuthLink(app, await sendLink(app));

    const refused = await finish(app, opened.state);

    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("Open the link in this browser");
    await expect(
      createUserTokenStore(app).get(OWNER, "eval-oauth"),
    ).resolves.toBeUndefined();
    expect((await finish(app, opened.state, opened.cookie)).status).toBe(200);
  });

  it("lets the first browser reopen the link and refuses a second browser", async () => {
    const app = await createEvalProviderAccountApp({ id: "eval-account-1" });
    const link = await sendLink(app);
    const opened = await openOAuthLink(app, link);

    const reopened = await open(app, link, opened.cookie);
    const elsewhere = await open(app, link);

    expect(reopened.status).toBe(302);
    expect(reopened.headers.get("set-cookie")).toBeNull();
    expect(elsewhere.status).toBe(409);
    expect(await elsewhere.text()).toContain("Link already opened");
  });

  it("refuses a signed-in person when the link belongs to someone else", async () => {
    const app = await createEvalProviderAccountApp({ id: "eval-account-1" });
    await seedLinkedPerson(app, {
      email: "owner@example.com",
      slackTeamId: "T0TEST",
      slackUserId: OWNER,
    });
    await seedLinkedPerson(app, {
      email: "other@example.com",
      slackTeamId: "T0TEST",
      slackUserId: "U0OTHER",
    });
    const link = await sendLink(app);

    const other = await openSignedIn(app, link, "other@example.com");
    const owner = await openSignedIn(app, link, "owner@example.com");

    expect(other.status).toBe(403);
    expect(await other.text()).toContain("This link is for someone else");
    expect(owner.status).toBe(302);
  });

  it("accepts a signed-in person when the Slack owner has no linked user", async () => {
    const app = await createEvalProviderAccountApp({ id: "eval-account-1" });
    await seedLinkedPerson(app, {
      email: "person@example.com",
      slackTeamId: "T0TEST",
      slackUserId: "U0PERSON",
    });

    const response = await openSignedIn(
      app,
      await sendLink(app),
      "person@example.com",
    );

    expect(response.status).toBe(302);
  });
});
