import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { and, eq } from "drizzle-orm";
import { createEngineContext } from "@/turn-steps/engine-context";
import type { AppContext } from "@/app/context";
import { Hono } from "hono";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import { connectionListSchema } from "@/api/schema";
import { createUserTokenStore } from "@/chat/capabilities/factory";
import { legacyWebActorUserId } from "@/chat/credentials/legacy-web-actor-id";
import { StateAdapterTokenStore } from "@/chat/credentials/state-adapter-token-store";
import {
  getMcpStoredOAuthCredentials,
  putMcpStoredOAuthCredentials,
} from "@/chat/mcp/auth-store";
import { resolveViewerUser } from "@/chat/identities/viewer";
import { juniorIdentities } from "@/db/schema";
import { GET as handleOAuthCallback } from "@/handlers/oauth-callback";
import {
  getCapturedSlackApiCalls,
  resetSlackApiMockState,
} from "../../msw/handlers/slack-api";
import { createEvalProviderAccountApp } from "../../fixtures/eval-provider-account";
import { createMcpTestApp } from "../../fixtures/mcp-http";
import {
  testWaitUntil,
  waitUntilCallbacks,
} from "../../fixtures/oauth-callback-after-harness";
import { openSignInLink } from "../../fixtures/oauth-gateway";
import {
  SERVICE_ACCOUNT_MCP_CODE,
  SERVICE_ACCOUNT_MCP_URL,
  useServiceAccountMcpServer,
} from "../../fixtures/service-account-mcp";
import { resetTestEnv } from "../../fixtures/stub-env";

function authenticatedApi(appContext: AppContext, email: string) {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (c, next) => {
    const viewer = await resolveViewerUser(appContext, email);
    if (!viewer) throw new Error(`missing viewer for ${email}`);
    c.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: appContext }));
  return app;
}

async function evalOAuthIdentities(appContext: AppContext) {
  return await appContext.sql
    .db()
    .select({
      email: juniorIdentities.email,
      emailVerified: juniorIdentities.emailVerified,
      userId: juniorIdentities.userId,
    })
    .from(juniorIdentities)
    .where(
      and(
        eq(juniorIdentities.provider, "eval-oauth"),
        eq(juniorIdentities.providerSubjectId, "eval-account-1"),
      ),
    );
}

async function listConnections(app: ReturnType<typeof authenticatedApi>) {
  const response = await app.request("http://localhost/api/connections");
  expect(response.status).toBe(200);
  return connectionListSchema.parse(await response.json()).connections;
}

describe("connections API", () => {
  let appContext: AppContext;

  beforeEach(async () => {
    resetSlackApiMockState();
    resetTestEnv({
      EVAL_OAUTH_CLIENT_ID: "eval-oauth-client",
      EVAL_OAUTH_CLIENT_SECRET: "eval-oauth-secret",
      JUNIOR_BASE_URL: "https://junior.example.com",
    });
    appContext = await createEvalProviderAccountApp({
      id: "eval-account-1",
      label: "person",
      verifiedEmails: ["personal@example.net", "Person@Example.com"],
    });
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
  });

  it("connects and disconnects the OAuth account of a plugin that also has an MCP server", async () => {
    const app = authenticatedApi(appContext, "person@example.com");
    const otherApp = authenticatedApi(appContext, "other@example.com");

    expect(await listConnections(app)).toEqual([
      {
        connected: false,
        description: "Eval OAuth fixture",
        displayName: "Eval OAuth",
        provider: "eval-oauth",
      },
    ]);

    const startResponse = await app.request(
      "http://localhost/api/connections/eval-oauth",
      {
        body: "{}",
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(startResponse.status).toBe(200);
    const { authorizationUrl } = (await startResponse.json()) as {
      authorizationUrl: string;
    };
    expect(authorizationUrl).toContain(
      "https://junior.example.com/_junior/connect/",
    );
    const opened = await openSignInLink(appContext, authorizationUrl);
    const authorization = new URL(opened.providerUrl);
    expect(authorization.origin + authorization.pathname).toBe(
      "https://example.com/junior-eval-oauth/oauth/authorize",
    );
    expect(authorization.searchParams.get("redirect_uri")).toBe(
      "https://junior.example.com/api/oauth/callback/eval-oauth",
    );
    const state = authorization.searchParams.get("state");
    expect(state).toBeTruthy();

    waitUntilCallbacks.length = 0;
    const callbackResponse = await handleOAuthCallback(
      appContext,
      new Request(
        `https://junior.example.com/api/oauth/callback/eval-oauth?state=${state}&code=eval-oauth-code`,
        { headers: { cookie: opened.cookie } },
      ),
      "eval-oauth",
      testWaitUntil,
      {
        botName: appContext.config.bot.name,
        callback: "gateway",
        catalog: appContext.catalog,
        engineCtx: createEngineContext(appContext),
      },
    );
    for (const callback of waitUntilCallbacks.splice(0)) {
      await callback();
    }
    expect(callbackResponse.status).toBe(200);
    expect(await callbackResponse.text()).not.toContain("return to Slack");
    expect(getCapturedSlackApiCalls("views.publish")).toEqual([]);

    expect(await listConnections(app)).toEqual([
      expect.objectContaining({ connected: true, provider: "eval-oauth" }),
    ]);
    expect(await listConnections(otherApp)).toEqual([
      expect.objectContaining({ connected: false, provider: "eval-oauth" }),
    ]);
    const viewer = await resolveViewerUser(appContext, "person@example.com");
    expect(await evalOAuthIdentities(appContext)).toEqual([
      {
        email: "person@example.com",
        emailVerified: true,
        userId: viewer?.id,
      },
    ]);
    const storedTokens = await createUserTokenStore(appContext).get(
      viewer!.id,
      "eval-oauth",
    );
    expect(storedTokens?.account).toEqual({
      id: "eval-account-1",
      label: "person",
    });

    const disconnectResponse = await app.request(
      "http://localhost/api/connections/eval-oauth",
      { method: "DELETE" },
    );
    expect(disconnectResponse.status).toBe(200);
    expect(await disconnectResponse.json()).toEqual({ disconnected: true });
    expect(await listConnections(app)).toEqual([
      expect.objectContaining({ connected: false, provider: "eval-oauth" }),
    ]);
    expect(await evalOAuthIdentities(appContext)).toEqual([]);
  });

  it("connects an MCP account only for the person who started the sign-in", async () => {
    useServiceAccountMcpServer();
    const { defineJuniorPlugins } = await import("@/app");
    const { app, context } = await createMcpTestApp({
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "docs-mcp",
            displayName: "Docs",
            description: "Docs MCP server",
            mcp: { transport: "http", url: SERVICE_ACCOUNT_MCP_URL },
          },
        }),
      ]),
    });
    const api = authenticatedApi(context, "person@example.com");
    const started = await api.request(
      "http://localhost/api/connections/docs-mcp",
      {
        body: "{}",
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    const { authorizationUrl } = (await started.json()) as {
      authorizationUrl: string;
    };
    const openAs = async (email: string) =>
      await openSignInLink(
        context,
        authorizationUrl,
        await resolveViewerUser(context, email),
      );

    await expect(openAs("other@example.com")).rejects.toThrow("403");
    const { cookie, providerUrl } = await openAs("person@example.com");
    const { searchParams } = new URL(providerUrl);
    const callbackUrl = `${searchParams.get("redirect_uri")}?code=${SERVICE_ACCOUNT_MCP_CODE}&state=${searchParams.get("state")}`;
    const otherBrowser = await app.request(callbackUrl);
    const before = await listConnections(api);
    const own = await app.request(callbackUrl, { headers: { cookie } });
    const after = await listConnections(api);
    await api.request("http://localhost/api/connections/docs-mcp", {
      method: "DELETE",
    });

    expect(otherBrowser.status).toBe(403);
    expect(before).toEqual([
      {
        connected: false,
        description: "Docs MCP server",
        displayName: "Docs",
        provider: "docs-mcp",
      },
    ]);
    expect(own.status).toBe(200);
    expect(after).toEqual([expect.objectContaining({ connected: true })]);
    expect(await listConnections(api)).toEqual(before);
  });

  it("sends the OAuth callback to the host dashboard base URL", async () => {
    appContext = await createEvalProviderAccountApp(
      { id: "eval-account-1", label: "person" },
      {
        dashboard: { baseURL: "https://dashboard.example.com", disabled: true },
      },
    );
    const app = authenticatedApi(appContext, "person@example.com");

    const startResponse = await app.request(
      "http://localhost/api/connections/eval-oauth",
      {
        body: "{}",
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(startResponse.status).toBe(200);
    const { authorizationUrl } = (await startResponse.json()) as {
      authorizationUrl: string;
    };
    const { providerUrl } = await openSignInLink(appContext, authorizationUrl);
    expect(new URL(providerUrl).searchParams.get("redirect_uri")).toBe(
      "https://dashboard.example.com/api/oauth/callback/eval-oauth",
    );
  });

  it("keeps a connection saved under the legacy web Actor id", async () => {
    const app = authenticatedApi(appContext, "person@example.com");
    const viewer = await resolveViewerUser(appContext, "person@example.com");
    const legacyUserId = legacyWebActorUserId("person@example.com");
    const rawStore = new StateAdapterTokenStore(appContext, appContext.state);
    await rawStore.set(legacyUserId, "eval-oauth", {
      accessToken: "legacy-access",
      account: { id: "eval-account-1", label: "person" },
      refreshToken: "legacy-refresh",
      scope: "read",
    });

    expect(await listConnections(app)).toEqual([
      expect.objectContaining({
        account: { label: "person" },
        connected: true,
        provider: "eval-oauth",
      }),
    ]);
    expect(await rawStore.get(legacyUserId, "eval-oauth")).toBeUndefined();
    expect(await rawStore.get(viewer!.id, "eval-oauth")).toMatchObject({
      accessToken: "legacy-access",
    });

    await rawStore.set(legacyUserId, "eval-oauth", {
      accessToken: "old-instance-access",
      refreshToken: "old-instance-refresh",
      scope: "read",
    });
    await putMcpStoredOAuthCredentials(appContext, legacyUserId, "eval-oauth", {
      tokens: { access_token: "legacy-mcp-access", token_type: "Bearer" },
    });

    const disconnectResponse = await app.request(
      "http://localhost/api/connections/eval-oauth",
      { method: "DELETE" },
    );
    expect(disconnectResponse.status).toBe(200);
    expect(await listConnections(app)).toEqual([
      expect.objectContaining({ connected: false, provider: "eval-oauth" }),
    ]);
    expect(await rawStore.get(legacyUserId, "eval-oauth")).toBeUndefined();
    expect(
      await getMcpStoredOAuthCredentials(appContext, viewer!.id, "eval-oauth"),
    ).toBeUndefined();
  });

  it("rejects providers without user OAuth", async () => {
    const response = await authenticatedApi(
      appContext,
      "person@example.com",
    ).request("http://localhost/api/connections/missing", { method: "DELETE" });

    expect(response.status).toBe(404);
  });
});
