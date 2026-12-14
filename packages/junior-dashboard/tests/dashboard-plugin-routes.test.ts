import { createHash, randomBytes } from "node:crypto";
import type { AppContext } from "@/app/context";
import { Hono } from "hono";
import { JUNIOR_IOS_CLIENT } from "@/api/mcp/oauth/client-metadata";
import {
  exchangeAuthorizationCode,
  issueAuthorizationCode,
} from "@/api/mcp/oauth/grants";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { defineJuniorPlugins } from "@sentry/junior";
import { findUserByEmail, setUserAdminFromSql } from "@/chat/plugins/viewer";
import {
  createPersonalToken,
  listPersonalTokens,
} from "@/personal-tokens/store";
import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import { createDashboardApp } from "../src/app";
import { auth, resetDashboardEnv } from "./dashboard-test-helpers";
import { createTestBuild } from "../../junior/tests/fixtures/test-build";
import { createTestAppContext } from "../../junior/tests/fixtures/app-context";
import { createTestApp } from "../../junior/tests/fixtures/test-app";
import { useDatabase } from "../../junior/tests/fixtures/sql";

let appContext: AppContext;
beforeEach(() => {
  appContext = createTestAppContext();
});

/** Issue an OAuth access token to the iOS app for one resource. */
async function issueOAuthToken(resource: string, scope: string) {
  const verifier = randomBytes(32).toString("base64url");
  const redirectUri = JUNIOR_IOS_CLIENT.redirectUris[0]!;
  const code = await issueAuthorizationCode({
    clientId: JUNIOR_IOS_CLIENT.clientId,
    codeChallenge: createHash("sha256").update(verifier).digest("base64url"),
    email: "person@sentry.io",
    redirectUri,
    resource,
    scope,
    state: appContext.state,
  });
  const result = await exchangeAuthorizationCode({
    clientId: JUNIOR_IOS_CLIENT.clientId,
    code,
    codeVerifier: verifier,
    redirectUri,
    state: appContext.state,
  });
  if (!result.ok) throw new Error(result.description);
  return result.tokens.access_token;
}

function notesRoutes() {
  const app = new Hono();
  app.get("/memories", (c) => c.json({ path: c.req.path, ok: true }));
  return app;
}

describe("dashboard plugin routes", () => {
  useDatabase();
  beforeEach(() => {
    vi.clearAllMocks();
    resetDashboardEnv();
  });

  afterEach(() => {
    resetDashboardEnv();
  });

  it("mounts dashboard routes through core app config", async () => {
    const { app } = await createTestApp({
      build: await createTestBuild({ createDashboardApp }),
      allowedDomains: ["sentry.io"],
      dashboard: {
        authRequired: false,
      },
      plugins: defineJuniorPlugins([]),
    });

    const dashboard = await app.fetch(new Request("http://localhost/"));
    expect(dashboard.status).toBe(200);
    expect(await dashboard.text()).toContain("dashboard-root");

    const info = await app.fetch(new Request("http://localhost/api/runtime"));
    expect(info.status).toBe(200);
    expect(await info.json()).toMatchObject({
      cwd: expect.any(String),
      providers: expect.any(Array),
    });

    const health = await app.fetch(new Request("http://localhost/health"));
    expect(health.status).toBe(200);
    expect(await health.json()).toMatchObject({
      status: "ok",
      service: "junior",
    });

    const oldInfo = await app.fetch(new Request("http://localhost/api/info"));
    expect(oldInfo.status).toBe(404);

    const chatRoute = await app.fetch(
      new Request("http://localhost/chat/legacy-id"),
    );
    expect(chatRoute.status).toBe(404);
  });

  it("mounts plugin API route apps under the authenticated namespace", async () => {
    const pluginApp = notesRoutes();
    const { app } = await createTestApp({
      build: await createTestBuild({ createDashboardApp }),
      allowedDomains: ["sentry.io"],
      dashboard: {
        authRequired: false,
      },
      plugins: defineJuniorPlugins([
        defineJuniorPlugin({
          manifest: {
            name: "notes",
            displayName: "Notes",
            description: "Notes plugin",
          },
          hooks: {
            apiRoutes() {
              return pluginApp;
            },
          },
        }),
      ]),
    });

    const response = await app.fetch(
      new Request("http://localhost/api/plugins/notes/memories"),
    );
    expect(response.status).toBe(200);
    await expect(response.json()).resolves.toEqual({
      path: "/memories",
      ok: true,
    });

    const health = await app.fetch(new Request("http://localhost/health"));
    expect(health.status).toBe(200);
  });

  it("protects plugin API route apps with dashboard auth", async () => {
    const pluginApp = notesRoutes();
    let callbackURL: string | undefined;
    const unauthenticated = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth(null, (value) => {
        callbackURL = value;
      }),
      pluginRoutes: [
        {
          app: pluginApp,
          pluginName: "notes",
          prefix: "/api/plugins/notes",
        },
      ],
    });
    const denied = await unauthenticated.fetch(
      new Request("http://localhost/api/plugins/notes/memories"),
    );
    expect(denied.status).toBe(401);
    await expect(denied.json()).resolves.toEqual({
      error: "unauthenticated",
    });
    // A browser that opens a plugin page, such as a link from Slack, signs
    // in and comes back.
    const page = await unauthenticated.fetch(
      new Request("http://localhost/api/plugins/notes/memories?id=1", {
        headers: { "sec-fetch-mode": "navigate" },
      }),
    );
    expect(page.status).toBe(302);
    const login = new URL(page.headers.get("location")!);
    expect(login.pathname).toBe("/auth/login");
    expect(login.searchParams.get("next")).toBe(
      "/api/plugins/notes/memories?id=1",
    );
    await unauthenticated.fetch(new Request(login));
    expect(callbackURL).toBe(
      "http://localhost/api/plugins/notes/memories?id=1",
    );

    const authenticated = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth({
        user: {
          email: "person@sentry.io",
          emailVerified: true,
        },
      }),
      pluginRoutes: [
        {
          app: pluginApp,
          pluginName: "notes",
          prefix: "/api/plugins/notes",
        },
      ],
    });
    const allowed = await authenticated.fetch(
      new Request("http://localhost/api/plugins/notes/memories"),
    );
    expect(allowed.status).toBe(200);
    await expect(allowed.json()).resolves.toEqual({
      path: "/memories",
      ok: true,
    });
  });

  it("lets a REST API OAuth token write, and rejects other bearer writes, before plugin dispatch", async () => {
    const { token } = await createPersonalToken(appContext, {
      email: "person@sentry.io",
      name: "CLI",
    });
    const apiToken = await issueOAuthToken("http://localhost/api", "api");
    const mcpToken = await issueOAuthToken(
      "http://localhost/api/mcp",
      "conversations:read",
    );
    let dispatched = 0;
    const pluginApp = new Hono();
    pluginApp.delete("/memories/:id", (c) => {
      dispatched += 1;
      return c.body(null, 204);
    });
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth(null),
      pluginRoutes: [
        {
          app: pluginApp,
          pluginName: "notes",
          prefix: "/api/plugins/notes",
        },
      ],
    });
    const remove = (bearer: string) =>
      app.fetch(
        new Request("http://localhost/api/plugins/notes/memories/memory-1", {
          headers: { authorization: `Bearer ${bearer}` },
          method: "DELETE",
        }),
      );

    const personal = await remove(token);
    const mcp = await remove(mcpToken);
    expect(personal.status).toBe(401);
    expect(mcp.status).toBe(401);
    // Authenticating a token records its use, so the token was never read.
    expect(
      await listPersonalTokens(appContext, "person@sentry.io"),
    ).toMatchObject([{ lastUsedAt: null }]);
    expect(dispatched).toBe(0);
    expect((await remove(apiToken)).status).toBe(204);
    expect(dispatched).toBe(1);
  });

  it("passes sanitized auth context to plugin API route apps", async () => {
    let pluginContext: unknown;
    const authenticated = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth({
        user: {
          email: "person@sentry.io",
          emailVerified: true,
          name: "Person",
        },
      }),
      pluginRoutes: [
        {
          app: {
            fetch(_request, context) {
              pluginContext = context;
              return Response.json({ ok: true });
            },
          },
          pluginName: "notes",
          prefix: "/api/plugins/notes",
        },
      ],
    });

    const response = await authenticated.fetch(
      new Request("http://localhost/api/plugins/notes/memories"),
    );
    expect(response.status).toBe(200);
    expect(pluginContext).toEqual({
      auth: {
        user: {
          email: "person@sentry.io",
          emailVerified: true,
          isAdmin: false,
          name: "Person",
        },
      },
      pluginName: "notes",
    });

    // The admin role comes from the stored user, not from the sign-in session.
    await setUserAdminFromSql(
      appContext,
      appContext.sql.db(),
      "person@sentry.io",
      true,
    );
    await authenticated.fetch(
      new Request("http://localhost/api/plugins/notes/memories"),
    );
    expect(pluginContext).toMatchObject({
      auth: { user: { email: "person@sentry.io", isAdmin: true } },
    });
  });

  it("does not pass core viewer state into plugin routes", async () => {
    const pluginApp = new Hono<{
      Variables: { viewer?: { email: string } };
    }>();
    pluginApp.get("/viewer", (c) =>
      c.json({ viewerEmail: c.get("viewer")?.email ?? null }),
    );
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authRequired: false,
      allowedDomains: [],
      pluginRoutes: [
        {
          app: pluginApp,
          pluginName: "viewer",
          prefix: "/api/plugins/viewer",
        },
      ],
    });
    const response = await app.fetch(
      new Request("http://localhost/api/plugins/viewer/viewer"),
    );
    await expect(response.json()).resolves.toEqual({ viewerEmail: null });
    // Core still resolves the dev viewer. The plugin route does not see it.
    expect(await findUserByEmail(appContext, "dev@example.com")).toMatchObject({
      email: "dev@example.com",
    });
  });
});
