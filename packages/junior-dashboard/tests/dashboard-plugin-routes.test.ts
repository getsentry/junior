import type { AppContext } from "@/app/context";
import { Hono } from "hono";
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
import { mockBuiltSystemPrompts } from "../../junior/tests/fixtures/built-system-prompts";
import { createTestAppContext } from "../../junior/tests/fixtures/app-context";
import { createTestApp } from "../../junior/tests/fixtures/test-app";
import { useDatabase } from "../../junior/tests/fixtures/sql";

let appContext: AppContext;
beforeEach(() => {
  appContext = createTestAppContext();
});

function mockDashboardVirtualConfig() {
  vi.doMock("#junior/config", () => ({
    botName: "junior",
    createDashboardApp,
    functionMaxDurationSeconds: undefined,
    dashboard: undefined,
    pluginRuntimeRegistrations: [],
    pluginSet: undefined,
    plugins: undefined,
  }));
  mockBuiltSystemPrompts();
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
    vi.doUnmock("#junior/config");
    vi.doUnmock("#junior/system-prompts");
    resetDashboardEnv();
  });

  it("mounts dashboard routes through core app config", async () => {
    mockDashboardVirtualConfig();
    const { app } = await createTestApp({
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
    mockDashboardVirtualConfig();
    const pluginApp = notesRoutes();
    const { app } = await createTestApp({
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
    const unauthenticated = createDashboardApp({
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
    const denied = await unauthenticated.fetch(
      new Request("http://localhost/api/plugins/notes/memories"),
    );
    expect(denied.status).toBe(401);
    await expect(denied.json()).resolves.toEqual({
      error: "unauthenticated",
    });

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

  it("rejects personal bearer token writes before plugin dispatch", async () => {
    const { token } = await createPersonalToken(appContext, {
      email: "person@sentry.io",
      name: "CLI",
    });
    let dispatched = false;
    const pluginApp = new Hono();
    pluginApp.delete("/memories/:id", (c) => {
      dispatched = true;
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

    const response = await app.fetch(
      new Request("http://localhost/api/plugins/notes/memories/memory-1", {
        headers: { authorization: `Bearer ${token}` },
        method: "DELETE",
      }),
    );
    expect(response.status).toBe(401);
    // Authenticating a token records its use, so the token was never read.
    expect(
      await listPersonalTokens(appContext, "person@sentry.io"),
    ).toMatchObject([{ lastUsedAt: null }]);
    expect(dispatched).toBe(false);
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
