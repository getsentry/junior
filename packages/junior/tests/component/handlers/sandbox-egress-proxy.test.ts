import { recordedEgressSignals } from "../../fixtures/egress-signals";
import type { AppContext } from "@/app/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { patchConfig } from "../../fixtures/config";

// The base URL and secret that sign and route egress credential tokens.
const EGRESS_OPTIONS = {
  deployment: { configuredBaseUrl: "https://junior.example.com" },
  secrets: { juniorSecret: "test-secret" },
};

// Each test's app has the sentry plugin, unless the test installs others.
const testApp = useAppContext(() => ({
  options: EGRESS_OPTIONS,
  pluginConfig: { inlineManifests: [sentryPlugin()] },
}));

import { createUserTokenStore } from "@/chat/capabilities/factory";
import {
  buildSandboxEgressNetworkPolicy,
  matchesSandboxEgressDomain,
  resolveSandboxCommandEnvironment,
} from "@/chat/sandbox/egress/policy";
import {
  isVercelSandboxEgressRequest,
  proxyVercelSandboxEgressRequest,
} from "@/chat/sandbox/egress/vercel";
import { createSandboxEgressCredentialToken } from "@/chat/sandbox/egress/session";
import { SANDBOX_EGRESS_PROXY_PATH } from "@/chat/sandbox/egress/proxy-path";
import type { CredentialSubject } from "@/chat/credentials/context";
import type { SandboxEgressTracePropagationConfig } from "@/chat/sandbox/egress/tracing";
import { ALL } from "@/handlers/sandbox-egress-proxy";
import type { InlinePluginManifestDefinition } from "@/chat/plugins/types";
import {
  createTestAppContext,
  useAppContext,
} from "../../fixtures/app-context";

const EGRESS_ID = "junior-sbx";
const ACTOR_ID = "U123";

let activeCredentialToken: string | undefined;

function sentryPlugin() {
  return {
    manifest: {
      name: "sentry",
      displayName: "Sentry",
      description: "Sentry",
      configKeys: [],
      envVars: {
        SENTRY_BOT_EMAIL: { exposeToCommandEnv: true },
      },
      commandEnv: {
        SENTRY_AUTHOR_EMAIL: "${SENTRY_BOT_EMAIL}",
        SENTRY_READ_ONLY: "1",
      },
      credentials: {
        type: "oauth-bearer" as const,
        domains: ["sentry.io", "us.sentry.io"],
        authTokenEnv: "SENTRY_AUTH_TOKEN",
        authTokenPlaceholder: "host_managed_credential",
      },
      oauth: {
        clientIdEnv: "SENTRY_CLIENT_ID",
        clientSecretEnv: "SENTRY_CLIENT_SECRET",
        authorizeEndpoint: "https://sentry.io/oauth/authorize/",
        tokenEndpoint: "https://sentry.io/oauth/token/",
        scope: "project:read",
      },
    },
  };
}

function githubPlugin() {
  return {
    manifest: {
      name: "github",
      displayName: "GitHub",
      description: "GitHub",
      configKeys: [],
      envVars: {},
      commandEnv: {
        GITHUB_READ_ONLY: "1",
        GITHUB_TOKEN: "ghp_host_managed_credential",
      },
      domains: ["api.github.com", "github.com"],
    },
  };
}

function headerOnlyPlugin() {
  return {
    manifest: {
      name: "header-only",
      displayName: "Header Only",
      description: "Header-only",
      configKeys: [],
      envVars: {},
      commandEnv: {
        HEADER_ONLY_READ_ONLY: "1",
      },
      domains: ["api.example.com"],
    },
  };
}

// Build an app whose plugins are the given manifests.
function installPlugins(
  ...plugins: InlinePluginManifestDefinition[]
): AppContext {
  return createTestAppContext({
    options: EGRESS_OPTIONS,
    pluginConfig: { inlineManifests: plugins },
  });
}

function setSandboxEgressUserActor(userId = ACTOR_ID): void {
  activeCredentialToken = createSandboxEgressCredentialToken(testApp(), {
    credentials: { actor: { type: "user", userId } },
    egressId: EGRESS_ID,
    ttlMs: 60_000,
  });
}

function setSandboxEgressSystemActor(input?: {
  name?: string;
  subject?: CredentialSubject;
}): void {
  activeCredentialToken = createSandboxEgressCredentialToken(testApp(), {
    credentials: {
      actor: { platform: "system", name: input?.name ?? "scheduler" },
      ...(input?.subject ? { subject: input.subject } : undefined),
    },
    egressId: EGRESS_ID,
    ttlMs: 60_000,
  });
}

// Connect `userId`'s Sentry account with this access token.
async function connectSentry(
  token = "sentry-token",
  userId = ACTOR_ID,
  app: AppContext = testApp(),
): Promise<void> {
  await createUserTokenStore(app).set(userId, "sentry", {
    accessToken: token,
    refreshToken: `refresh-${token}`,
    expiresAt: Date.now() + 60 * 60_000,
    scope: "project:read",
  });
}

function authorizationOf(call: unknown[] | undefined): string | null {
  return new Headers((call?.[1] as RequestInit | undefined)?.headers).get(
    "authorization",
  );
}

function egressRequest(
  input: {
    host?: string;
    method?: string;
    path?: string;
    proxyPath?: string;
    forwardedPath?: string | null;
    scheme?: string | null;
    port?: string;
    body?: BodyInit;
    /** The Authorization header. `null` sends none. */
    credential?: string | null;
    headers?: Record<string, string>;
  } = {},
): Request {
  const upstreamPath = input.path ?? "/api/0/issues/";
  const proxyPath =
    input.proxyPath ??
    (activeCredentialToken
      ? `${SANDBOX_EGRESS_PROXY_PATH}/${activeCredentialToken}`
      : upstreamPath);
  const forwardedPath =
    input.forwardedPath === undefined ? upstreamPath : input.forwardedPath;
  return new Request(`https://junior.example.com${proxyPath}`, {
    method: input.method ?? "GET",
    headers: {
      "vercel-forwarded-host": input.host ?? "sentry.io",
      ...(input.scheme === null
        ? undefined
        : { "vercel-forwarded-scheme": input.scheme ?? "https" }),
      "vercel-sandbox-oidc-token": "signed-token",
      ...(forwardedPath !== null
        ? { "vercel-forwarded-path": forwardedPath }
        : undefined),
      ...(input.port ? { "vercel-forwarded-port": input.port } : undefined),
      ...(input.credential === null
        ? undefined
        : {
            authorization: input.credential ?? "Bearer host_managed_credential",
          }),
      ...(input.headers ?? {}),
    },
    ...(input.body === undefined ? undefined : { body: input.body }),
  });
}

function proxy(
  request: Request,
  fetchMock: typeof fetch = vi.fn(
    async () => new Response("ok"),
  ) as typeof fetch,
  tracePropagation: SandboxEgressTracePropagationConfig = {},
): Promise<Response> {
  return proxyVercelSandboxEgressRequest(testApp(), request, {
    fetch: fetchMock,
    tracePropagation,
    verifyOidc: async () => ({ sandbox_id: EGRESS_ID }),
  });
}

describe("sandbox egress proxy composition", () => {
  beforeEach(async () => {
    activeCredentialToken = undefined;
  });

  afterEach(async () => {
    vi.restoreAllMocks();
  });

  it("builds provider-neutral egress policy for provider domains", () => {
    expect(matchesSandboxEgressDomain("SENTRY.IO", "sentry.io")).toBe(true);
    expect(matchesSandboxEgressDomain("eu.sentry.io", "sentry.io")).toBe(false);
    const token = createSandboxEgressCredentialToken(testApp(), {
      credentials: { actor: { type: "user", userId: ACTOR_ID } },
      egressId: EGRESS_ID,
      ttlMs: 60_000,
    });
    const credentialEgress = {
      credentialToken: token,
      domains: ["sentry.io", "us.sentry.io"],
    };
    expect(
      buildSandboxEgressNetworkPolicy(testApp(), {
        credentialToken: token,
      }),
    ).toEqual({ credentialEgress });

    // A credentialed domain does not also get trace headers.
    expect(
      buildSandboxEgressNetworkPolicy(testApp(), {
        credentialToken: token,
        traceConfig: { domains: ["sentry.io"] },
        traceHeaders: { "sentry-trace": "trace-span-1" },
      }),
    ).toEqual({ credentialEgress });
  });

  it("adds trace headers only for configured trace domains", () => {
    const app = installPlugins(sentryPlugin(), githubPlugin());

    expect(
      buildSandboxEgressNetworkPolicy(app, {
        traceConfig: { domains: ["*.sentry.io"] },
        traceHeaders: {
          "sentry-trace": "trace-span-1",
          baggage: "sentry-release=abc",
          traceparent: "00-trace-span-01",
        },
      }),
    ).toEqual({
      traceHeaders: {
        domains: ["*.sentry.io"],
        headers: {
          "sentry-trace": "trace-span-1",
          baggage: "sentry-release=abc",
          traceparent: "00-trace-span-01",
        },
      },
    });
  });

  it("does not reuse Slack signing secret for sandbox egress tokens", () => {
    const config = testApp().config;
    const configured = patchConfig(testApp(), {
      secrets: { ...config.secrets, juniorSecret: undefined },
      slack: { ...config.slack, signingSecret: "test-slack-signing-secret" },
    });

    expect(() =>
      createSandboxEgressCredentialToken(configured, {
        credentials: { actor: { type: "user", userId: ACTOR_ID } },
        egressId: EGRESS_ID,
        ttlMs: 60_000,
      }),
    ).toThrow("Cannot determine sandbox egress secret (set JUNIOR_SECRET)");
  });

  it("resolves command env for registered sandbox providers", async () => {
    await expect(resolveSandboxCommandEnvironment(testApp())).resolves.toEqual({
      SENTRY_READ_ONLY: "1",
      SENTRY_AUTH_TOKEN: "host_managed_credential",
    });
  });

  it("resolves command env for every registered sandbox provider", async () => {
    const app = installPlugins(githubPlugin(), sentryPlugin());

    await expect(resolveSandboxCommandEnvironment(app)).resolves.toEqual({
      GITHUB_READ_ONLY: "1",
      GITHUB_TOKEN: "ghp_host_managed_credential",
      SENTRY_READ_ONLY: "1",
      SENTRY_AUTH_TOKEN: "host_managed_credential",
    });
  });

  it("does not invent token env placeholders for domain-only providers", async () => {
    const app = installPlugins(headerOnlyPlugin());

    await expect(resolveSandboxCommandEnvironment(app)).resolves.toEqual({
      HEADER_ONLY_READ_ONLY: "1",
    });
  });

  it("resolves host env bindings for sandbox commands", async () => {
    const app = createTestAppContext({
      env: { SENTRY_BOT_EMAIL: "123+sentry[bot]@users.noreply.github.com" },
      options: EGRESS_OPTIONS,
      pluginConfig: { inlineManifests: [sentryPlugin()] },
    });

    await expect(resolveSandboxCommandEnvironment(app)).resolves.toEqual({
      SENTRY_AUTHOR_EMAIL: "123+sentry[bot]@users.noreply.github.com",
      SENTRY_READ_ONLY: "1",
      SENTRY_AUTH_TOKEN: "host_managed_credential",
    });
  });

  it("requires OIDC before forwarded routing details", async () => {
    const response = await ALL(
      testApp(),
      new Request("https://junior.example.com/api/0/issues/"),
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: "Missing Vercel Sandbox OIDC token",
    });
  });

  it("rejects unbound delegated credential subjects under signed egress contexts", async () => {
    activeCredentialToken = createSandboxEgressCredentialToken(testApp(), {
      credentials: {
        actor: { platform: "system", name: "scheduler" },
        subject: {
          type: "user",
          userId: ACTOR_ID,
          allowedWhen: "private-direct-conversation",
        } as any,
      },
      egressId: EGRESS_ID,
      ttlMs: 60_000,
    });

    const response = await proxy(
      egressRequest({
        host: "sentry.io",
        path: "/api/0/issues/1",
      }),
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "Sandbox egress credential context is not authorized",
    });
  });

  it("preserves delegated credential subjects under system actor contexts", async () => {
    setSandboxEgressSystemActor({
      subject: {
        type: "user",
        userId: ACTOR_ID,
        allowedWhen: "private-direct-conversation",
        binding: {
          type: "slack-direct-conversation",
          teamId: "T123",
          channelId: "D123",
          signature: "v1=test",
        },
      },
    });
    await connectSentry("token-subject");
    const fetchMock = vi.fn(async () => new Response("ok"));

    const response = await proxy(
      egressRequest({
        host: "sentry.io",
        path: "/api/0/issues/1",
      }),
      fetchMock as typeof fetch,
    );

    expect(response.status).toBe(200);
    expect(authorizationOf(fetchMock.mock.calls[0])).toBe(
      "Bearer token-subject",
    );
  });

  it("prefers Vercel forwarded path over the normalized proxy URL path", async () => {
    setSandboxEgressUserActor();
    await connectSentry();

    const fetchMock = vi.fn(async (url: URL | string, init?: RequestInit) => {
      expect(String(url)).toBe(
        "https://sentry.io/api/0/organizations/sentry/?query=is%3Aunresolved",
      );
      expect(
        new Headers(init?.headers).get("vercel-forwarded-path"),
      ).toBeNull();
      return new Response("ok", { status: 200 });
    });

    const response = await proxy(
      egressRequest({
        path: "/api/0/organizations/sentry",
        headers: {
          "vercel-forwarded-path":
            "/api/0/organizations/sentry/?query=is%3Aunresolved",
        },
      }),
      fetchMock as typeof fetch,
    );

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("ok");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("rejects sandbox egress requests without a forwarded path", async () => {
    setSandboxEgressUserActor();

    const fetchMock = vi.fn();
    const response = await proxy(
      egressRequest({
        forwardedPath: null,
        proxyPath: `${SANDBOX_EGRESS_PROXY_PATH}/${activeCredentialToken}`,
      }),
      fetchMock as typeof fetch,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Missing forwarded path",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("recognizes root-path forwarded sandbox proxy requests", () => {
    expect(isVercelSandboxEgressRequest(egressRequest())).toBe(true);
    expect(
      isVercelSandboxEgressRequest(
        new Request("https://junior.example.com/api/0/issues/", {
          headers: {
            "vercel-forwarded-host": "sentry.io",
            "vercel-forwarded-scheme": "https",
          },
        }),
      ),
    ).toBe(false);
  });

  it("does not synthesize an empty body for bodyless methods", async () => {
    setSandboxEgressUserActor();
    await connectSentry();

    const fetchMock = vi.fn(async (_url: URL | string, init?: RequestInit) => {
      expect(init?.method).toBe("DELETE");
      expect(init).not.toHaveProperty("body");
      return new Response("ok", { status: 200 });
    });

    const response = await proxy(
      egressRequest({ method: "DELETE" }),
      fetchMock as typeof fetch,
    );

    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not read already-consumed OPTIONS preflight body", async () => {
    setSandboxEgressUserActor();
    await connectSentry();
    // Replicate the runtime pre-consuming the preflight body before our handler.
    const req = egressRequest({ method: "OPTIONS", body: "" });
    await req.arrayBuffer(); // req.bodyUsed is now true
    const fetchMock = vi.fn(async () => new Response("ok", { status: 200 }));
    const response = await proxy(req, fetchMock);
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("issues separate user credentials per actor", async () => {
    setSandboxEgressUserActor();
    await connectSentry("token-u123");
    await connectSentry("token-u456", "U456");

    const fetchMock = vi.fn(async (_url: URL | string, init?: RequestInit) => {
      return new Response(new Headers(init?.headers).get("authorization"));
    });

    const firstResponse = await proxy(
      egressRequest({ path: "/api/0/issues/1" }),
      fetchMock as typeof fetch,
    );
    await expect(firstResponse.text()).resolves.toBe("Bearer token-u123");

    setSandboxEgressUserActor("U456");
    const secondResponse = await proxy(
      egressRequest({
        path: "/api/0/issues/2",
        headers: { "vercel-sandbox-oidc-token": "signed-token-2" },
      }),
      fetchMock as typeof fetch,
    );
    await expect(secondResponse.text()).resolves.toBe("Bearer token-u456");
  });

  it("issues user credentials on every hop instead of remembering them", async () => {
    setSandboxEgressUserActor();
    await connectSentry("token-first-session");

    const fetchMock = vi.fn(async (_url: URL | string, init?: RequestInit) => {
      return new Response(new Headers(init?.headers).get("authorization"));
    });

    const firstResponse = await proxy(
      egressRequest({ path: "/api/0/issues/1" }),
      fetchMock as typeof fetch,
    );
    await expect(firstResponse.text()).resolves.toBe(
      "Bearer token-first-session",
    );

    await connectSentry("token-second-session");
    setSandboxEgressUserActor();
    const secondResponse = await proxy(
      egressRequest({ path: "/api/0/issues/2" }),
      fetchMock as typeof fetch,
    );
    await expect(secondResponse.text()).resolves.toBe(
      "Bearer token-second-session",
    );
  });

  it("retries once on upstream 403 and recovers or records permission denied", async () => {
    setSandboxEgressUserActor();
    await connectSentry("token-1");
    const denied = () =>
      new Response("Permission denied for this organization", { status: 403 });
    const responses = [
      denied,
      () => new Response("ok", { status: 200 }),
      denied,
      denied,
    ];
    // Each upstream call rotates the stored token, so each fresh lease
    // carries the next token.
    const fetchMock = vi.fn(async (_url: URL | string, _init?: RequestInit) => {
      const respond = responses[fetchMock.mock.calls.length - 1]!;
      await connectSentry(`token-${fetchMock.mock.calls.length + 1}`);
      return respond();
    });

    const recovered = await proxy(
      egressRequest({ path: "/api/0/issues/1" }),
      fetchMock as typeof fetch,
    );
    expect(recovered.status).toBe(200);
    await expect(recovered.text()).resolves.toBe("ok");
    expect(fetchMock.mock.calls.map(authorizationOf)).toEqual([
      "Bearer token-1",
      "Bearer token-2",
    ]);
    await expect(
      recordedEgressSignals(testApp(), EGRESS_ID).then(
        (signals) => signals.permissionDenied,
      ),
    ).resolves.toBeUndefined();

    const persistent = await proxy(
      egressRequest({ path: "/api/0/issues/2" }),
      fetchMock as typeof fetch,
    );
    expect(persistent.status).toBe(403);
    const body = await persistent.text();
    expect(body).toBe("Permission denied for this organization");
    expect(body).not.toContain("junior-auth-required");
    // User grants are not remembered, so the second hop issues again.
    expect(fetchMock.mock.calls.map(authorizationOf)).toEqual([
      "Bearer token-1",
      "Bearer token-2",
      "Bearer token-3",
      "Bearer token-4",
    ]);
    await expect(
      recordedEgressSignals(testApp(), EGRESS_ID).then(
        (signals) => signals.permissionDenied,
      ),
    ).resolves.toMatchObject({
      provider: "sentry",
      grant: { name: "default", access: "read" },
      message:
        "sentry returned HTTP 403 after the runtime injected the default grant. The request was forwarded; this is not a local runtime block.",
      source: "upstream",
      status: 403,
      upstreamHost: "sentry.io",
      upstreamPath: "/api/0/issues/2",
    });
  });

  it("does not apply subdomain transforms to the apex host", async () => {
    const base = sentryPlugin();
    const app = installPlugins({
      manifest: {
        ...base.manifest,
        domains: ["sentry.io"],
        credentials: {
          ...base.manifest.credentials,
          domains: ["us.sentry.io"],
        },
      },
    });
    activeCredentialToken = createSandboxEgressCredentialToken(app, {
      credentials: { actor: { type: "user", userId: ACTOR_ID } },
      egressId: EGRESS_ID,
      ttlMs: 60_000,
    });
    await connectSentry("sentry-token", ACTOR_ID, app);

    const fetchMock = vi.fn();

    const response = await proxyVercelSandboxEgressRequest(
      app,
      egressRequest(),
      {
        fetch: fetchMock as typeof fetch,
        tracePropagation: {},
        verifyOidc: async () => ({ sandbox_id: EGRESS_ID }),
      },
    );

    expect(response.status).toBe(403);
    await expect(response.json()).resolves.toEqual({
      error: "Credential lease does not cover forwarded host",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("forwards upstream response headers to the sandbox", async () => {
    setSandboxEgressUserActor();
    await connectSentry();

    const upstreamHeaders = new Headers();
    upstreamHeaders.append("set-cookie", "session=provider; Path=/");
    upstreamHeaders.append("x-request-id", "req-123");

    const response = await proxy(
      egressRequest(),
      vi.fn(
        async () => new Response("ok", { headers: upstreamHeaders }),
      ) as typeof fetch,
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("set-cookie")).toBe("session=provider; Path=/");
    expect(response.headers.get("x-request-id")).toBe("req-123");
  });

  it("drops upstream encoding headers after host fetch decodes the body", async () => {
    setSandboxEgressUserActor();
    await connectSentry();

    const response = await proxy(
      egressRequest(),
      vi.fn(
        async () =>
          new Response("ok", {
            headers: {
              "content-encoding": "gzip",
              "content-length": "999",
              "x-request-id": "req-123",
            },
          }),
      ) as typeof fetch,
    );

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe("ok");
    expect(response.headers.get("content-encoding")).toBeNull();
    expect(response.headers.get("content-length")).toBeNull();
    expect(response.headers.get("x-request-id")).toBe("req-123");
  });

  it("rejects forwarded hosts with embedded ports", async () => {
    const fetchMock = vi.fn();

    const response = await proxy(
      egressRequest({ host: "sentry.io:8080", port: "443" }),
      fetchMock as typeof fetch,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid forwarded host",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects invalid forwarded ports", async () => {
    const fetchMock = vi.fn();

    const response = await proxy(
      egressRequest({ port: "65536" }),
      fetchMock as typeof fetch,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid forwarded port",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects invalid forwarded paths", async () => {
    const fetchMock = vi.fn();

    const response = await proxy(
      egressRequest({
        headers: {
          "vercel-forwarded-path": "//evil.example/api/0/issues/",
        },
      }),
      fetchMock as typeof fetch,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Invalid forwarded path",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires the verified OIDC token to identify the sandbox session", async () => {
    const fetchMock = vi.fn();

    const response = await proxyVercelSandboxEgressRequest(
      testApp(),
      egressRequest(),
      {
        fetch: fetchMock as typeof fetch,
        verifyOidc: async () => ({ sub: "sandbox" }),
      },
    );

    expect(response.status).toBe(401);
    await expect(response.json()).resolves.toEqual({
      error: "Vercel Sandbox OIDC token did not include sandbox_id",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects plaintext forwarded schemes before credential injection", async () => {
    const fetchMock = vi.fn();

    const response = await proxy(
      egressRequest({ scheme: "http" }),
      fetchMock as typeof fetch,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Forwarded scheme must be https",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires the Vercel forwarded scheme header", async () => {
    const fetchMock = vi.fn();

    const response = await proxy(
      egressRequest({ scheme: null }),
      fetchMock as typeof fetch,
    );

    expect(response.status).toBe(400);
    await expect(response.json()).resolves.toEqual({
      error: "Missing forwarded scheme",
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("requires a signed credential context", async () => {
    await connectSentry();

    const response = await proxy(egressRequest());

    expect(response.status).toBe(403);
  });

  it("rejects credential context tokens from a different sandbox session", async () => {
    activeCredentialToken = createSandboxEgressCredentialToken(testApp(), {
      credentials: { actor: { type: "user", userId: ACTOR_ID } },
      egressId: "different-egress-session",
      ttlMs: 60_000,
    });
    await connectSentry();

    const response = await proxy(egressRequest());

    expect(response.status).toBe(403);
  });

  it("rejects tampered credential tokens", async () => {
    setSandboxEgressUserActor();
    activeCredentialToken = `${activeCredentialToken ?? ""}tampered`;
    await connectSentry();

    const response = await proxy(egressRequest());

    expect(response.status).toBe(403);
  });
});
