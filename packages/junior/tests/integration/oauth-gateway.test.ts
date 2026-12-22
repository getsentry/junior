import { beforeEach, describe, expect, it } from "vitest";
import { defineJuniorPlugins, type JuniorApp } from "@/app";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { startOAuthFlow } from "@/chat/oauth-flow";
import { createSignInAuth, resolveSignInAuthConfig } from "@/chat/sign-in/auth";
import { deliverSlackSignIn } from "@/chat/slack/oauth-private-delivery";
import { evalOAuthPlugin } from "../fixtures/eval-oauth-plugin";
import {
  GOOGLE_SIGN_IN_BASE_URL,
  signInWithGoogle,
  useGoogleAccount,
} from "../fixtures/google-sign-in";
import { createCookieSignInDashboardApp } from "../fixtures/mcp-http";
import {
  gatewayRedirect,
  type GatewayRedirect,
} from "../fixtures/oauth-gateway";
import { TEST_CHANNEL_ID, TEST_USER_ID } from "../fixtures/slack/factories/ids";
import { slackApiOutbox } from "../fixtures/slack-api-outbox";
import { linkSlackUser } from "../fixtures/slack-user";
import { resetTestEnv } from "../fixtures/stub-env";
import { createTestApp } from "../fixtures/test-app";
import { createTestBuild } from "../fixtures/test-build";
import { resetSlackApiMockState } from "../msw/handlers/slack-api";

const PROVIDER = evalOAuthPlugin.manifest.name;
const DASHBOARD = { baseURL: GOOGLE_SIGN_IN_BASE_URL };

describe("personal sign-in links", () => {
  let junior: JuniorApp;

  beforeEach(async () => {
    resetSlackApiMockState();
    resetTestEnv({
      EVAL_OAUTH_CLIENT_ID: "eval-oauth-client",
      EVAL_OAUTH_CLIENT_SECRET: "eval-oauth-secret",
      GOOGLE_CLIENT_ID: "google-client",
      GOOGLE_CLIENT_SECRET: "google-secret",
      JUNIOR_BASE_URL: GOOGLE_SIGN_IN_BASE_URL,
      JUNIOR_SECRET: "0123456789abcdef0123456789abcdef",
    });
    junior = await createTestApp({
      allowedDomains: ["example.com"],
      build: await createTestBuild({
        createDashboardApp: createCookieSignInDashboardApp,
      }),
      dashboard: DASHBOARD,
      plugins: defineJuniorPlugins([evalOAuthPlugin]),
    });
  });

  async function sendSlackLink(): Promise<string> {
    const started = await startOAuthFlow(junior.context, PROVIDER, {
      actorId: TEST_USER_ID,
      actor: { platform: "slack", teamId: "T123", userId: TEST_USER_ID },
      channelId: TEST_CHANNEL_ID,
      authorization: {
        callback: "gateway",
        deliver: (request) =>
          deliverSlackSignIn(junior.context, request, {
            channelId: TEST_CHANNEL_ID,
            userId: TEST_USER_ID,
          }),
      },
    });
    expect(started).toEqual({ ok: true, delivery: "in_context" });
    return slackApiOutbox.authorizationLinks(TEST_USER_ID).at(-1)!;
  }

  async function open(link: string, cookie = "") {
    return await junior.app.request(link, { headers: { cookie } });
  }

  async function finish({ providerUrl }: GatewayRedirect, cookie: string) {
    const approval = await fetch(providerUrl, { redirect: "manual" });
    return await junior.app.request(approval.headers.get("location")!, {
      headers: { cookie },
    });
  }

  function providerState({ providerUrl }: GatewayRedirect): string {
    return new URL(providerUrl).searchParams.get("state")!;
  }

  async function storedTokens() {
    return await createUserTokenStore(junior.context).get(
      TEST_USER_ID,
      PROVIDER,
    );
  }

  async function sessionCookie(email: string): Promise<string> {
    const auth = createSignInAuth(
      junior.context,
      resolveSignInAuthConfig(
        junior.context,
        "junior",
        ["example.com"],
        DASHBOARD,
      ),
    );
    useGoogleAccount({ email, hd: "example.com" });
    const { session } = await signInWithGoogle(auth);
    return session.headers.get("cookie")!;
  }

  it("connects the account only in the browser that opened the Slack link", async () => {
    const link = await sendSlackLink();
    expect(link).toMatch(
      /^https:\/\/junior\.example\.com\/_junior\/connect\/[\w-]{22}\.[\w-]{43}$/,
    );

    const response = await open(link);

    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("set-cookie")).toMatch(
      /^__Host-junior_oauth_[\w-]{22}=[\w-]{43}; Path=\/; Max-Age=600; HttpOnly; SameSite=Lax; Secure$/,
    );
    const opened = gatewayRedirect(response);
    expect(opened.providerUrl).toMatch(
      /^https:\/\/example\.com\/junior-eval-oauth\/oauth\/authorize\?/,
    );

    const [cookieName] = opened.cookie.split("=");
    for (const cookie of ["", `${cookieName}=forged`]) {
      const refused = await finish(opened, cookie);
      expect(refused.status).toBe(403);
      expect(await refused.text()).toContain("Not started in this browser");
    }
    expect(await storedTokens()).toBeUndefined();

    expect((await finish(opened, opened.cookie)).status).toBe(200);
    expect(await storedTokens()).toMatchObject({
      accessToken: "eval-oauth-access-token",
    });
  });

  it("keeps the sign-in when another browser brings back a provider error", async () => {
    const opened = gatewayRedirect(await open(await sendSlackLink()));
    const callback = new URL(
      `${GOOGLE_SIGN_IN_BASE_URL}/api/oauth/callback/${PROVIDER}`,
    );
    callback.searchParams.set("error", "access_denied");
    callback.searchParams.set("state", providerState(opened));

    expect((await open(callback.toString())).status).toBe(403);

    expect((await finish(opened, opened.cookie)).status).toBe(200);
  });

  it("accepts no browser record that Junior did not encrypt", async () => {
    const opened = gatewayRedirect(await open(await sendSlackLink()));
    const cookieName = opened.cookie.split("=")[0]!;
    await junior.context.state.set(
      `junior:oauth_gateway:v1:browser:${providerState(opened)}`,
      { cookieName, token: "forged" },
    );

    const refused = await finish(opened, `${cookieName}=forged`);

    expect(refused.status).toBe(403);
    expect(await storedTokens()).toBeUndefined();
  });

  it("opens again in the same browser and not in another one", async () => {
    const link = await sendSlackLink();
    const opened = gatewayRedirect(await open(link));

    const again = await open(link, opened.cookie);
    expect(again.status).toBe(302);
    expect(again.headers.get("location")).toBe(opened.providerUrl);
    expect(again.headers.get("set-cookie")).toBeNull();

    const elsewhere = await open(link);
    expect(elsewhere.status).toBe(409);
    expect(elsewhere.headers.get("set-cookie")).toBeNull();
    expect(await elsewhere.text()).toContain("Link already opened");
  });

  it("leaves the link for the person after a HEAD request from a link checker", async () => {
    const link = await sendSlackLink();

    const checked = await junior.app.request(link, { method: "HEAD" });
    expect(checked.status).toBe(204);
    expect(checked.headers.get("set-cookie")).toBeNull();

    expect((await open(link)).status).toBe(302);
  });

  it("refuses a signed-in User who is not the link's owner, and leaves the link for its owner", async () => {
    await linkSlackUser(junior.context, "owner@example.com", TEST_USER_ID);
    const link = await sendSlackLink();

    const refused = await open(link, await sessionCookie("other@example.com"));
    expect(refused.status).toBe(403);
    expect(await refused.text()).toContain("This link is for someone else");

    const owner = await open(link, await sessionCookie("owner@example.com"));
    expect(owner.status).toBe(302);
  });

  it("lets a signed-in User open a link sent to a Slack person with no User", async () => {
    const link = await sendSlackLink();

    const response = await open(
      link,
      await sessionCookie("person@example.com"),
    );

    expect(response.status).toBe(302);
  });

  it("says that a link with the wrong secret expired", async () => {
    const link = await sendSlackLink();

    const response = await open(`${link.slice(0, -43)}${"A".repeat(43)}`);

    expect(response.status).toBe(400);
    expect(await response.text()).toContain("Link expired");
  });
});
