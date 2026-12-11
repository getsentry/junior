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
import { createTestBuild } from "../../junior/tests/fixtures/test-build";
import { createTestAppContext } from "../../junior/tests/fixtures/app-context";
import { createTestApp } from "../../junior/tests/fixtures/test-app";
import { useDatabase } from "../../junior/tests/fixtures/sql";

let appContext: AppContext;
beforeEach(() => {
  appContext = createTestAppContext();
});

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

  it("lets a bearer session write and checks the origin of cookie writes", async () => {
    let deleted = 0;
    const pluginApp = new Hono();
    pluginApp.delete("/memories/:id", (c) => {
      deleted += 1;
      return c.body(null, 204);
    });
    const dashboard = (credential: "bearer" | "cookie") =>
      createDashboardApp({
        app: appContext,
        agentName: "Junior",
        allowedDomains: ["sentry.io"],
        auth: auth({
          credential,
          user: { email: "person@sentry.io", emailVerified: true },
        }),
        pluginRoutes: [
          { app: pluginApp, pluginName: "notes", prefix: "/api/plugins/notes" },
        ],
      });
    const write = (headers: Record<string, string>) =>
      new Request("http://localhost/api/plugins/notes/memories/memory-1", {
        headers,
        method: "DELETE",
      });

    // The iOS app sends its session as a bearer token, with no `Origin`.
    const ios = dashboard("bearer");
    expect((await ios.fetch(write({}))).status).toBe(204);
    // A bearer session cannot open pages or manage personal tokens. Login
    // asks for Google sign-in instead of sending it back to the page.
    const page = await ios.fetch(new Request("http://localhost/conversations"));
    expect(page.status).toBe(302);
    const login = await ios.fetch(
      new Request(
        new URL(page.headers.get("location") ?? "", "http://localhost"),
      ),
    );
    expect(login.headers.get("location")).toMatch(
      /^https:\/\/accounts\.google\.com\//,
    );
    expect(
      (await ios.fetch(new Request("http://localhost/api/personal-tokens")))
        .status,
    ).toBe(401);

    // Browsers send the cookie from any site, so a cookie write must come
    // from this origin.
    const browser = dashboard("cookie");
    expect(
      (await browser.fetch(write({ origin: "https://evil.test" }))).status,
    ).toBe(403);
    expect((await browser.fetch(write({}))).status).toBe(403);
    expect(
      (await browser.fetch(write({ origin: "http://localhost" }))).status,
    ).toBe(204);
    expect(deleted).toBe(2);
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
