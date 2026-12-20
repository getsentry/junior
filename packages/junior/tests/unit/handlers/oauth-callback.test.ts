import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createEngineContext } from "@/turn-steps/engine-context";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { http, HttpResponse } from "msw";
import { mswServer } from "../../msw/server";
import type { PluginOAuthConfig } from "@/chat/plugins/types";
import { queueSlackApiError } from "../../msw/handlers/slack-api";

const BASE_URL = "https://example.com";
const waitUntilCallbacks: Array<() => Promise<unknown> | void> = [];
const resolveOAuthAccount = vi.fn();

const SENTRY_OAUTH_CONFIG = {
  clientIdEnv: "SENTRY_CLIENT_ID",
  clientSecretEnv: "SENTRY_CLIENT_SECRET",
  authorizeEndpoint: "https://sentry.io/oauth/authorize/",
  tokenEndpoint: "https://sentry.io/oauth/token/",
  scope: "event:read org:read project:read team:read",
};
const EXAMPLE_OAUTH_CONFIG = {
  clientIdEnv: "EXAMPLE_CLIENT_ID",
  clientSecretEnv: "EXAMPLE_CLIENT_SECRET",
  authorizeEndpoint: "https://api.example.com/v1/oauth/authorize",
  tokenEndpoint: "https://api.example.com/v1/oauth/token",
  authorizeParams: { audience: "workspace" },
  tokenAuthMethod: "basic" as const,
  tokenExtraHeaders: { "Content-Type": "application/json" },
};
const GITHUB_OAUTH_CONFIG = {
  clientIdEnv: "GITHUB_APP_CLIENT_ID",
  clientSecretEnv: "GITHUB_APP_CLIENT_SECRET",
  authorizeEndpoint: "https://github.com/login/oauth/authorize",
  tokenEndpoint: "https://github.com/login/oauth/access_token",
  treatEmptyScopeAsUnreported: true,
};

function oauthPlugin(
  name: string,
  displayName: string,
  domain: string,
  oauth: PluginOAuthConfig,
) {
  return {
    manifest: {
      name,
      displayName,
      description: `${displayName} plugin`,
      configKeys: [],
      credentials: { type: "oauth-bearer" as const, domains: [domain] },
      oauth,
    },
  };
}

import { createUserTokenStore } from "@/chat/capabilities/factory";
import type { AppContext } from "@/app/context-types";
import { useAppContext } from "../../fixtures/app-context";
import { patchConfig } from "../../fixtures/config";
import { useDatabase } from "../../fixtures/sql";
import { signInBrowserCookie } from "../../fixtures/oauth-gateway";
import { useLogRecords } from "../../fixtures/logging";
import { GET } from "@/handlers/oauth-callback";
import type { WaitUntilFn } from "@/handlers/types";

useDatabase();

const testWaitUntil: WaitUntilFn = (task) => {
  waitUntilCallbacks.push(typeof task === "function" ? task : () => task);
};

let catalog: AppContext["catalog"];

const records = useLogRecords();
const testApp = useAppContext({
  env: {
    EXAMPLE_CLIENT_ID: "example-client-id",
    EXAMPLE_CLIENT_SECRET: "example-client-secret",
    GITHUB_APP_CLIENT_ID: "github-client-id",
    GITHUB_APP_CLIENT_SECRET: "github-client-secret",
    JUNIOR_BASE_URL: BASE_URL,
    JUNIOR_BOT_NAME: "junior",
    JUNIOR_STATE_ADAPTER: "memory",
    SENTRY_CLIENT_ID: "client-id",
    SENTRY_CLIENT_SECRET: "client-secret",
  },
  pluginConfig: {
    inlineManifests: [
      oauthPlugin("sentry", "Sentry", "sentry.io", SENTRY_OAUTH_CONFIG),
      oauthPlugin(
        "example",
        "Example",
        "api.example.com",
        EXAMPLE_OAUTH_CONFIG,
      ),
      oauthPlugin("github", "GitHub", "api.github.com", GITHUB_OAUTH_CONFIG),
    ],
  },
  plugins: [
    defineJuniorPlugin({
      ...oauthPlugin("github", "GitHub", "api.github.com", GITHUB_OAUTH_CONFIG),
      hooks: { resolveOAuthAccount },
    }),
  ],
});
beforeEach(async () => {
  catalog = testApp().catalog;
  await testApp().state.connect();
  resolveOAuthAccount.mockReset();
  waitUntilCallbacks.length = 0;
});

afterEach(async () => {
  vi.restoreAllMocks();
});

async function makeRequest(url: string): Promise<Request> {
  const state = new URL(url).searchParams.get("state");
  return new Request(url, {
    headers: state
      ? { cookie: await signInBrowserCookie(testApp(), state) }
      : {},
  });
}

async function putStoredState(key: string, value: unknown): Promise<void> {
  await testApp().state.set(key, value);
}

async function getStoredState<T>(key: string): Promise<T | null> {
  return await testApp().state.get<T>(key);
}

async function getStoredTokens(userId: string, provider: string) {
  return await createUserTokenStore(testApp()).get(userId, provider);
}

type CapturedTokenRequest = {
  body: string;
  headers: Record<string, string>;
  method: string;
  url: string;
};

async function captureTokenRequest(
  request: Request,
): Promise<CapturedTokenRequest> {
  return {
    url: request.url,
    method: request.method,
    headers: Object.fromEntries(request.headers.entries()),
    body: await request.text(),
  };
}

const TOKEN_ENDPOINTS = [
  SENTRY_OAUTH_CONFIG.tokenEndpoint,
  EXAMPLE_OAUTH_CONFIG.tokenEndpoint,
  GITHUB_OAUTH_CONFIG.tokenEndpoint,
];

function mockJsonFetch(
  payload: Record<string, unknown>,
): CapturedTokenRequest[] {
  const requests: CapturedTokenRequest[] = [];
  mswServer.use(
    ...TOKEN_ENDPOINTS.map((endpoint) =>
      http.post(endpoint, async ({ request }) => {
        requests.push(await captureTokenRequest(request));
        return HttpResponse.json(payload);
      }),
    ),
  );
  return requests;
}

function mockFailedFetch(status: number): CapturedTokenRequest[] {
  const requests: CapturedTokenRequest[] = [];
  mswServer.use(
    ...TOKEN_ENDPOINTS.map((endpoint) =>
      http.post(endpoint, async ({ request }) => {
        requests.push(await captureTokenRequest(request));
        return HttpResponse.text("failed", { status });
      }),
    ),
  );
  return requests;
}

function mockInvalidJsonFetch(): CapturedTokenRequest[] {
  const requests: CapturedTokenRequest[] = [];
  mswServer.use(
    ...TOKEN_ENDPOINTS.map((endpoint) =>
      http.post(endpoint, async ({ request }) => {
        requests.push(await captureTokenRequest(request));
        return HttpResponse.text("not-json", {
          headers: { "Content-Type": "application/json" },
        });
      }),
    ),
  );
  return requests;
}

describe("oauth callback handler", () => {
  it("returns styled HTML 404 for unknown provider", async () => {
    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/unknown?code=abc&state=xyz",
      ),
      "unknown",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(404);
    const body = await response.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("Unknown provider");
  });

  it("returns styled HTML 400 when code or state is missing", async () => {
    const response = await GET(
      testApp(),
      await makeRequest("https://example.com/api/oauth/callback/sentry"),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("missing required parameters");
  });

  it("returns styled HTML 400 for expired state", async () => {
    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?code=abc&state=nonexistent",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("expired");
    expect(body).toContain(
      "connect your Sentry account again to get a new link",
    );
  });

  it("returns styled HTML 400 for provider mismatch", async () => {
    const stateKey = "oauth-state:test-state-123";
    await putStoredState(stateKey, {
      userId: "U123",
      actor: { platform: "slack", teamId: "T123", userId: "U123" },
      provider: "github",
    });

    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?code=abc&state=test-state-123",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("mismatch");
  });

  it("deletes state key after reading (one-time use)", async () => {
    const stateKey = "oauth-state:test-state-456";
    await putStoredState(stateKey, {
      userId: "U123",
      actor: { platform: "slack", teamId: "T123", userId: "U123" },
      provider: "sentry",
    });

    mockJsonFetch({
      access_token: "new-access",
      refresh_token: "new-refresh",
      expires_in: 3600,
    });

    await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?code=auth-code&state=test-state-456",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(await getStoredState(stateKey)).toBeFalsy();
  });

  it("handles callbacks when the state adapter starts disconnected", async () => {
    const stateKey = "oauth-state:cold-start";
    await putStoredState(stateKey, {
      userId: "U123",
      actor: { platform: "slack", teamId: "T123", userId: "U123" },
      provider: "sentry",
    });

    mockJsonFetch({
      access_token: "new-access",
      refresh_token: "new-refresh",
      expires_in: 3600,
    });

    const request = await makeRequest(
      "https://example.com/api/oauth/callback/sentry?code=auth-code&state=cold-start",
    );
    await testApp().state.disconnect();

    const response = await GET(testApp(), request, "sentry", testWaitUntil, {
      botName: testApp().config.bot.name,
      callback: "gateway",
      catalog,
      engineCtx: createEngineContext(testApp()),
    });

    expect(response.status).toBe(200);
    expect(await getStoredTokens("U123", "sentry")).toMatchObject({
      accessToken: "new-access",
    });
  });

  it("returns styled HTML 500 when client credentials are missing", async () => {
    const stateKey = "oauth-state:test-state-789";
    await putStoredState(stateKey, {
      userId: "U123",
      actor: { platform: "slack", teamId: "T123", userId: "U123" },
      provider: "sentry",
    });
    const response = await GET(
      patchConfig(testApp(), { pluginEnv: {} }),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?code=abc&state=test-state-789",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("credentials");
  });

  it("exchanges code for tokens and stores them", async () => {
    const stateKey = "oauth-state:exchange-test";
    await putStoredState(stateKey, {
      userId: "U456",
      actor: { platform: "slack", teamId: "T123", userId: "U456" },
      provider: "sentry",
      channelId: "C123",
      threadTs: "123.456",
    });

    mockJsonFetch({
      access_token: "new-access-token",
      refresh_token: "new-refresh-token",
      expires_in: 7200,
    });

    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?code=valid-code&state=exchange-test",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("referrer-policy")).toBe("no-referrer");
    expect(response.headers.get("x-content-type-options")).toBe("nosniff");
    expect(response.headers.get("content-security-policy")).toContain(
      "frame-ancestors 'none'",
    );
    const body = await response.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("Sentry account connected");
    expect(body).toContain("You can close this tab and return to Slack.");
    expect(body).not.toContain("You can close this tab and return to Junior.");

    const stored = (await getStoredTokens("U456", "sentry")) as {
      accessToken: string;
      refreshToken: string;
      scope?: string;
    };
    expect(stored).toBeDefined();
    expect(stored.accessToken).toBe("new-access-token");
    expect(stored.refreshToken).toBe("new-refresh-token");
    expect(stored.scope).toBe("event:read org:read project:read team:read");
    const event = records.find(
      (record) => record.eventName === "oauth.callback.completed",
    );
    expect(event?.attributes).toMatchObject({
      "app.log.audit": true,
      "user.id": "U456",
      "app.actor.id": "U456",
      "app.credential.provider": "sentry",
      "app.credential.scope": "event:read org:read project:read team:read",
    });
    expect(JSON.stringify(event)).not.toContain("new-access-token");
  });

  it("uses basic auth and json body for token exchange without expires_in", async () => {
    const stateKey = "oauth-state:example-exchange";
    await putStoredState(stateKey, {
      userId: "U999",
      actor: { platform: "slack", teamId: "T123", userId: "U999" },
      provider: "example",
    });

    const requests = mockJsonFetch({
      access_token: "example-access-token",
      refresh_token: "example-refresh-token",
    });

    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/example?code=valid-code&state=example-exchange",
      ),
      "example",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(200);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      url: "https://api.example.com/v1/oauth/token",
      method: "POST",
      headers: expect.objectContaining({
        accept: "application/json",
        authorization: `Basic ${Buffer.from("example-client-id:example-client-secret").toString("base64")}`,
        "content-type": "application/json",
      }),
    });
    expect(JSON.parse(requests[0]!.body)).toEqual({
      grant_type: "authorization_code",
      code: "valid-code",
      redirect_uri: `${BASE_URL}/api/oauth/callback/example`,
    });

    const stored = (await getStoredTokens("U999", "example")) as {
      accessToken: string;
      refreshToken: string;
      expiresAt?: number;
    };
    expect(stored).toMatchObject({
      accessToken: "example-access-token",
      refreshToken: "example-refresh-token",
    });
    expect(stored.expiresAt).toBeUndefined();
  });

  it("stores GitHub App user tokens when GitHub returns an empty OAuth scope", async () => {
    const stateKey = "oauth-state:github-exchange";
    await putStoredState(stateKey, {
      userId: "U777",
      actor: { platform: "slack", teamId: "T123", userId: "U777" },
      provider: "github",
    });

    resolveOAuthAccount.mockReturnValue({
      id: "12345",
      label: "actor",
      url: "https://github.com/actor",
    });
    mockJsonFetch({
      access_token: "github-user-token",
      refresh_token: "github-refresh-token",
      expires_in: 28_800,
      scope: "",
    });

    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/github?code=valid-code&state=github-exchange",
      ),
      "github",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(200);
    const body = await response.text();
    expect(body).toContain("Connected as actor.");
    expect(body).not.toContain("account is connected.");
    const stored = (await getStoredTokens("U777", "github")) as {
      account?: { id: string; label?: string; url?: string };
      accessToken: string;
      refreshToken: string;
      scope?: string;
    };
    expect(stored).toMatchObject({
      accessToken: "github-user-token",
      account: {
        id: "12345",
        label: "actor",
        url: "https://github.com/actor",
      },
      refreshToken: "github-refresh-token",
    });
    expect(stored.scope).toBeUndefined();
    expect(resolveOAuthAccount).toHaveBeenCalledWith(
      expect.objectContaining({
        tokenResponse: expect.objectContaining({
          access_token: "github-user-token",
        }),
        tokens: expect.objectContaining({
          accessToken: "github-user-token",
          refreshToken: "github-refresh-token",
        }),
      }),
    );
  });

  it("keeps a successful OAuth connection when identity linking fails", async () => {
    const stateKey = "oauth-state:github-identity-link-failure";
    await putStoredState(stateKey, {
      userId: "U777",
      provider: "github",
      actor: { platform: "slack", teamId: "T777", userId: "U777" },
    });

    resolveOAuthAccount.mockReturnValue({
      id: "12345",
      handle: "actor",
      label: "actor",
    });
    mockJsonFetch({
      access_token: "github-user-token",
      refresh_token: "github-refresh-token",
      expires_in: 28_800,
      scope: "",
    });
    queueSlackApiError("users.info", { error: "user_not_found" });

    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/github?code=valid-code&state=github-identity-link-failure",
      ),
      "github",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(200);
    expect(await getStoredTokens("U777", "github")).toMatchObject({
      accessToken: "github-user-token",
      account: { id: "12345", handle: "actor" },
    });
  });

  it("rejects callback grants whose explicit scope is missing required access", async () => {
    const stateKey = "oauth-state:missing-scope";
    await putStoredState(stateKey, {
      userId: "U456",
      actor: { platform: "slack", teamId: "T123", userId: "U456" },
      provider: "sentry",
      channelId: "C123",
      threadTs: "123.456",
    });

    mockJsonFetch({
      access_token: "new-access-token",
      refresh_token: "new-refresh-token",
      expires_in: 7200,
      scope: "event:read org:read project:read",
    });

    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?code=valid-code&state=missing-scope",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("did not grant the required access");
    expect(await getStoredTokens("U456", "sentry")).toBeUndefined();
    expect(waitUntilCallbacks).toHaveLength(0);
  });

  it("returns styled HTML 500 when token exchange fails", async () => {
    const stateKey = "oauth-state:fail-exchange";
    await putStoredState(stateKey, {
      userId: "U789",
      actor: { platform: "slack", teamId: "T123", userId: "U789" },
      provider: "sentry",
    });

    mockFailedFetch(400);

    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?code=bad-code&state=fail-exchange",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("failed");
  });

  it("returns styled HTML 500 when token exchange returns invalid JSON", async () => {
    const stateKey = "oauth-state:invalid-token-json";
    await putStoredState(stateKey, {
      userId: "U789",
      actor: { platform: "slack", teamId: "T123", userId: "U789" },
      provider: "sentry",
    });

    mockInvalidJsonFetch();

    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?code=bad-code&state=invalid-token-json",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(500);
    const body = await response.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("incomplete token response");
    expect(await getStoredTokens("U789", "sentry")).toBeUndefined();
  });

  it("returns styled HTML 400 when user denies authorization", async () => {
    const stateKey = "oauth-state:deny-test";
    await putStoredState(stateKey, {
      userId: "U999",
      actor: { platform: "slack", teamId: "T123", userId: "U999" },
      provider: "sentry",
    });

    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?error=access_denied&state=deny-test",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("declined");
    expect(body).toContain(
      "connect your Sentry account again if you change your mind",
    );
    expect(body).not.toContain("auth command");
    expect(await getStoredState(stateKey)).toBeFalsy();
  });

  it("returns styled HTML 400 for provider-returned errors", async () => {
    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?error=server_error&state=some-state",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).toContain("<!DOCTYPE html>");
    expect(body).toContain("server_error");
  });

  it("escapes HTML in provider error parameter to prevent XSS", async () => {
    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?error=%3Cscript%3Ealert(1)%3C/script%3E&state=xss-test",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).not.toContain("<script>");
    expect(body).toContain("&lt;script&gt;");
  });

  it("escapes HTML in error message content to prevent XSS", async () => {
    const response = await GET(
      testApp(),
      await makeRequest(
        "https://example.com/api/oauth/callback/sentry?error=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E&state=xss-msg-test",
      ),
      "sentry",
      testWaitUntil,
      {
        botName: testApp().config.bot.name,
        callback: "gateway",
        catalog,
        engineCtx: createEngineContext(testApp()),
      },
    );

    expect(response.status).toBe(400);
    const body = await response.text();
    expect(body).not.toContain("<img");
    expect(body).toContain("&lt;img");
  });
});
