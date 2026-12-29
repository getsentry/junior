import type { AppContext } from "@/app/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { JUNIOR_VERSION } from "@sentry/junior/version";
import { readUserSettings } from "@/chat/identities/user-settings";
import { upsertIdentity } from "@/chat/identities/sql";
import { findUserByEmail } from "@/chat/identities/viewer";
import { createDashboardApp } from "../src/app";
import {
  DASHBOARD_BUILD_HEADER,
  DASHBOARD_VERSION_HEADER,
} from "../src/dashboard-version";
import {
  dashboardClientBuildName,
  readDashboardClientManifest,
} from "../src/public-assets";
import type { DashboardSession } from "../src/auth";
import { auth, resetDashboardEnv } from "./dashboard-test-helpers";
import { patchConfig } from "../../junior/tests/fixtures/config";
import { createTestAppContext } from "../../junior/tests/fixtures/app-context";
import { useDatabase } from "../../junior/tests/fixtures/sql";

let appContext: AppContext;
beforeEach(() => {
  appContext = createTestAppContext();
});

function dashboard(context: AppContext, session: DashboardSession | null) {
  return createDashboardApp({
    app: context,
    agentName: "Junior",
    allowedDomains: ["sentry.io"],
    auth: auth(session),
  });
}

async function storedSettings(email: string) {
  const user = await findUserByEmail(appContext, email);
  return user ? await readUserSettings(appContext, user.id) : undefined;
}

describe("dashboard routes", () => {
  useDatabase();
  beforeEach(() => {
    resetDashboardEnv();
  });

  afterEach(() => {
    vi.doUnmock("#junior/config");
    resetDashboardEnv();
  });

  it("redirects unauthenticated dashboard page requests to login", async () => {
    const app = dashboard(appContext, null);

    const response = await app.fetch(new Request("http://localhost/"));

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "http://localhost/auth/login",
    );
  });

  it("protects sub-routes at root basePath from unauthenticated access", async () => {
    const app = dashboard(appContext, null);

    for (const path of [
      "/code",
      "/conversations",
      "/conversations/slack%3AC1%3A123",
      "/conversations/slack%3AC1%3A123?view=tools",
      "/locations",
      "/locations/destination-1",
      "/system",
      "/system/plugins/github",
      "/automations",
      "/automations/task-1",
      "/automations/task-1/executions",
      "/memories",
      "/memories/memory-1",
      "/settings",
      "/settings/api-tokens",
      "/spaces/22222222-2222-4222-8222-222222222222",
      "/system/workspaces",
      "/system/workspaces/new",
      "/system/workspaces/11111111-1111-4111-8111-111111111111",
    ]) {
      const response = await app.fetch(new Request(`http://localhost${path}`));
      expect(response.status).toBe(302);
      const location = new URL(response.headers.get("location")!);
      expect(`${location.origin}${location.pathname}`).toBe(
        "http://localhost/auth/login",
      );
      expect(location.searchParams.get("next")).toBe(path);
    }
  });

  it("uses the requested dashboard path as the Google sign-in callback", async () => {
    let callbackURL: string | undefined;
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth(null, (value) => {
        callbackURL = value;
      }),
    });
    const unauthenticated = await app.fetch(
      new Request("http://localhost/conversations/slack%3AC1%3A123?view=tools"),
    );
    const loginUrl = unauthenticated.headers.get("location");
    expect(loginUrl).toBeTruthy();

    const signIn = await app.fetch(new Request(loginUrl!));

    expect(signIn.status).toBe(302);
    expect(callbackURL).toBe(
      "http://localhost/conversations/slack%3AC1%3A123?view=tools",
    );
  });

  it("returns authenticated host routes through Google sign-in", async () => {
    const path = "/_junior/acp/auth/11111111-1111-4111-8111-111111111111";
    let callbackURL: string | undefined;
    const handle = vi.fn(() => new Response("authenticated route"));
    const authenticatedRoutes = [
      {
        handler: handle,
        method: ["GET", "POST"] as const,
        path: "/_junior/acp/auth/:transactionId",
      },
    ];
    const unauthenticatedApp = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authenticatedRoutes,
      allowedDomains: ["sentry.io"],
      auth: auth(null, (value) => {
        callbackURL = value;
      }),
    });
    const unauthenticated = await unauthenticatedApp.fetch(
      new Request(`http://localhost${path}`),
    );
    expect(unauthenticated.status).toBe(302);
    const loginURL = new URL(unauthenticated.headers.get("location")!);
    expect(loginURL.pathname).toBe("/auth/login");
    expect(loginURL.searchParams.get("next")).toBe(path);

    await unauthenticatedApp.fetch(new Request(loginURL));
    expect(callbackURL).toBe(`http://localhost${path}`);
    expect(handle).not.toHaveBeenCalled();

    const authenticatedApp = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authenticatedRoutes,
      allowedDomains: ["sentry.io"],
      auth: auth({
        user: {
          email: "person@sentry.io",
          emailVerified: true,
          name: "ACP User",
        },
      }),
    });
    const page = await authenticatedApp.request(`http://localhost${path}`);
    await expect(page.text()).resolves.toBe("authenticated route");
    expect(handle).toHaveBeenCalledWith(
      expect.objectContaining({ method: "GET" }),
      expect.objectContaining({
        id: (await findUserByEmail(appContext, "person@sentry.io"))?.id,
      }),
    );
  });

  it("signs a person in when they open a file link, and returns them to the file", async () => {
    const path = "/api/threads/local%3Aacp%3A1/attachments/file-1";
    let callbackURL: string | undefined;
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth(null, (value) => {
        callbackURL = value;
      }),
    });
    const read = await app.fetch(new Request(`http://localhost${path}`));
    expect(read.status).toBe(401);

    const opened = await app.fetch(
      new Request(`http://localhost${path}`, {
        headers: { "Sec-Fetch-Dest": "document" },
      }),
    );
    expect(opened.status).toBe(302);
    await app.fetch(new Request(opened.headers.get("location")!));
    expect(callbackURL).toBe(`http://localhost${path}`);
  });

  it("rejects disallowed users on authenticated host routes", async () => {
    const handle = vi.fn(() => new Response("authenticated route"));
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authenticatedRoutes: [
        {
          handler: handle,
          path: "/_junior/acp/auth/:transactionId",
        },
      ],
      allowedDomains: ["sentry.io"],
      auth: auth({
        user: {
          email: "person@example.com",
          emailVerified: true,
        },
      }),
    });

    const response = await app.request(
      "/_junior/acp/auth/11111111-1111-4111-8111-111111111111",
    );

    expect(response.status).toBe(403);
    expect(handle).not.toHaveBeenCalled();
  });

  it("starts OAuth on the JUNIOR_BASE_URL origin", async () => {
    process.env["BETTER_AUTH_URL"] = "https://legacy-auth.example.com";
    process.env["JUNIOR_BASE_URL"] = "https://junior.example.com";
    let callbackURL: string | undefined;
    let errorCallbackURL: string | undefined;
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth(null, (value, errorValue) => {
        callbackURL = value;
        errorCallbackURL = errorValue;
      }),
    });
    const canonicalLogin =
      "https://junior.example.com/auth/login?next=%2Fconversations%2Fslack%253AC1%253A123%3Fview%3Dtools";

    const directLogin = await app.fetch(
      new Request(
        "https://junior-prod.vercel.app/auth/login?next=%2Fconversations%2Fslack%253AC1%253A123%3Fview%3Dtools",
      ),
    );

    expect(directLogin.status).toBe(302);
    expect(directLogin.headers.get("location")).toBe(canonicalLogin);
    expect(callbackURL).toBeUndefined();

    const unauthenticated = await app.fetch(
      new Request(
        "https://junior-prod.vercel.app/conversations/slack%3AC1%3A123?view=tools",
      ),
    );

    expect(unauthenticated.status).toBe(302);
    expect(unauthenticated.headers.get("location")).toBe(canonicalLogin);

    const signIn = await app.fetch(
      new Request(unauthenticated.headers.get("location")!),
    );

    expect(signIn.status).toBe(302);
    expect(signIn.headers.get("location")).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
    expect(callbackURL).toBe(
      "https://junior.example.com/conversations/slack%3AC1%3A123?view=tools",
    );
    expect(errorCallbackURL).toBe(canonicalLogin);
  });

  it("preserves non-root dashboard base paths through Google sign-in", async () => {
    let callbackURL: string | undefined;
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth(null, (value) => {
        callbackURL = value;
      }),
      basePath: "/ops",
    });

    const unauthenticated = await app.fetch(
      new Request("http://localhost/ops/conversations/slack%3AC1%3A123"),
    );
    const loginUrl = unauthenticated.headers.get("location");
    expect(loginUrl).toBeTruthy();
    expect(new URL(loginUrl!).searchParams.get("next")).toBe(
      "/ops/conversations/slack%3AC1%3A123",
    );

    const signIn = await app.fetch(new Request(loginUrl!));

    expect(signIn.status).toBe(302);
    expect(callbackURL).toBe(
      "http://localhost/ops/conversations/slack%3AC1%3A123",
    );
  });

  it("starts sign-in when the auth prefix overlaps the login route", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth(null),
      authPath: "/auth",
    });

    const response = await app.fetch(
      new Request("http://localhost/auth/login"),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "https://accounts.google.com/o/oauth2/v2/auth",
    );
  });

  it("falls back to the dashboard root for unsafe login return paths", async () => {
    let callbackURL: string | undefined;
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth(null, (value) => {
        callbackURL = value;
      }),
    });

    const response = await app.fetch(
      new Request(
        "http://localhost/auth/login?next=https%3A%2F%2Fevil.example%2Fconversations",
      ),
    );

    expect(response.status).toBe(302);
    expect(callbackURL).toBe("http://localhost/");
  });

  it("does not restart Google sign-in for an already authorized session", async () => {
    let startedGoogleSignIn = false;
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth(
        {
          user: {
            email: "person@sentry.io",
            emailVerified: true,
          },
        },
        () => {
          startedGoogleSignIn = true;
        },
      ),
    });

    const response = await app.fetch(
      new Request(
        "http://localhost/auth/login?next=%2Fconversations%2Fslack%253AC1%253A123",
      ),
    );

    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe(
      "http://localhost/conversations/slack%3AC1%3A123",
    );
    expect(startedGoogleSignIn).toBe(false);
  });

  it("can explicitly disable dashboard auth for local development", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      authRequired: false,
      allowedDomains: [],
    });

    const page = await app.fetch(new Request("http://localhost/"));
    expect(page.status).toBe(200);

    const me = await app.fetch(new Request("http://localhost/api/me"));
    expect(me.status).toBe(200);
    expect(me.headers.get("cache-control")).toBe("no-store");
    expect(await me.json()).toEqual({
      autoArchiveDefault: false,
      autoArchiveGraceHours: 24,
      user: {
        email: "dev@example.com",
        emailVerified: true,
        isAdmin: false,
      },
    });
    expect(await findUserByEmail(appContext, "dev@example.com")).toMatchObject({
      email: "dev@example.com",
    });

    const create = await app.fetch(
      new Request("http://localhost/api/threads", {
        body: "{}",
        headers: { "content-type": "application/json" },
        method: "POST",
      }),
    );
    expect(create.status).toBe(400);
    await expect(create.json()).resolves.toEqual({
      error:
        "Invalid request body. idempotencyKey: Invalid input: expected string, received undefined.",
    });
  });

  it("rejects unauthenticated product API requests without diagnostics", async () => {
    const app = dashboard(appContext, null);

    for (const path of [
      "/api/health",
      "/api/runtime",
      "/api/plugins",
      "/api/skills",
      "/api/skills/self-update",
      "/api/threads",
      "/api/threads/stats",
      "/api/people",
      "/api/people/person%40sentry.io",
      "/api/objects",
      "/api/locations",
      "/api/locations/destination-1",
      "/api/plugin-reports",
      "/api/openapi.json",
      "/api/threads/slack%3AC1%3A123",
      "/api/config",
      "/api/me",
    ]) {
      const response = await app.fetch(new Request(`http://localhost${path}`));
      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ error: "unauthenticated" });
    }
  });

  it("allows verified users from an allowed Google hosted domain", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@sentry.io",
        emailVerified: true,
      },
    });

    const response = await app.fetch(
      new Request("http://localhost/api/runtime"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = (await response.json()) as { providers: string[] };
    expect(body.providers).toEqual(expect.any(Array));
  });

  it("allows verified users when Better Auth omits the Google hosted domain", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@SENTRY.IO",
        emailVerified: true,
      },
    });

    const response = await app.fetch(
      new Request("http://localhost/api/runtime"),
    );

    expect(response.status).toBe(200);
  });

  it("rejects a verified session whose email is not a valid email", async () => {
    for (const email of ["@sentry.io", "sentry.io"]) {
      const app = dashboard(appContext, {
        user: { email, emailVerified: true },
      });

      const response = await app.fetch(
        new Request("http://localhost/api/runtime"),
      );

      expect(response.status).toBe(403);
    }
  });

  it("requires a verified email for the allowed email-domain fallback", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@sentry.io",
        emailVerified: false,
      },
    });

    const response = await app.fetch(
      new Request("http://localhost/api/runtime"),
    );

    expect(response.status).toBe(403);
  });

  it("updates the signed-in viewer display name", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@sentry.io",
        emailVerified: true,
        name: "Person",
      },
    });

    const response = await app.fetch(
      new Request("http://localhost/api/me", {
        body: JSON.stringify({ displayName: "New Name" }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      autoArchiveDefault: false,
      autoArchiveGraceHours: 24,
      user: {
        email: "person@sentry.io",
        emailVerified: true,
        isAdmin: false,
        name: "New Name",
      },
    });
    expect(await findUserByEmail(appContext, "person@sentry.io")).toMatchObject(
      {
        displayName: "New Name",
      },
    );

    const autoArchive = await app.fetch(
      new Request("http://localhost/api/me", {
        body: JSON.stringify({
          autoArchiveDefault: true,
          autoArchiveGraceHours: 72,
        }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
    );
    expect(autoArchive.status).toBe(200);
    await expect(autoArchive.json()).resolves.toMatchObject({
      autoArchiveDefault: true,
      autoArchiveGraceHours: 72,
      user: { name: "New Name" },
    });
    expect(await storedSettings("person@sentry.io")).toEqual({
      autoArchiveDefault: true,
      autoArchiveGraceHours: 72,
    });

    const tooLong = await app.fetch(
      new Request("http://localhost/api/me", {
        body: JSON.stringify({ autoArchiveGraceHours: 24 * 8 }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
    );
    expect(tooLong.status).toBe(400);
    expect(await findUserByEmail(appContext, "person@sentry.io")).toMatchObject(
      {
        displayName: "New Name",
      },
    );
    expect(await storedSettings("person@sentry.io")).toEqual({
      autoArchiveDefault: true,
      autoArchiveGraceHours: 72,
    });
  });

  it("rejects an empty display name", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@sentry.io",
        emailVerified: true,
      },
    });

    const response = await app.fetch(
      new Request("http://localhost/api/me", {
        body: JSON.stringify({ displayName: "   " }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
    );

    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: "Invalid request body." });
    expect(
      (await findUserByEmail(appContext, "person@sentry.io"))?.displayName,
    ).toBeUndefined();
  });

  it("keeps mock profile edits process-local", async () => {
    const app = createDashboardApp({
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
      mockThreads: true,
    });

    const response = await app.fetch(
      new Request("http://localhost/api/me", {
        body: JSON.stringify({ displayName: "Mock Name" }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      autoArchiveDefault: false,
      autoArchiveGraceHours: 24,
      user: {
        email: "person@sentry.io",
        emailVerified: true,
        isAdmin: false,
        name: "Mock Name",
      },
    });
    expect(
      (await findUserByEmail(appContext, "person@sentry.io"))?.displayName,
    ).toBeUndefined();

    await app.fetch(
      new Request("http://localhost/api/me", {
        body: JSON.stringify({ autoArchiveDefault: true }),
        headers: { "content-type": "application/json" },
        method: "PATCH",
      }),
    );
    expect(await storedSettings("person@sentry.io")).toBeUndefined();

    const me = await app.fetch(new Request("http://localhost/api/me"));
    expect(await me.json()).toEqual({
      autoArchiveDefault: true,
      autoArchiveGraceHours: 24,
      user: {
        email: "person@sentry.io",
        emailVerified: true,
        isAdmin: false,
        name: "Mock Name",
      },
    });
  });

  it("returns the signed-in identity", async () => {
    await upsertIdentity(appContext, appContext.sql, {
      avatarUrl: "https://avatars.slack-edge.com/person_512.png",
      email: "person@sentry.io",
      emailVerified: true,
      kind: "user",
      provider: "slack",
      providerSubjectId: "U123",
      providerTenantId: "T123",
    });
    const app = dashboard(appContext, {
      session: {
        token: "secret-session-token",
      },
      user: {
        email: "person@sentry.io",
        emailVerified: true,
        name: "Dashboard User",
      },
    } as DashboardSession);

    const me = await app.fetch(new Request("http://localhost/api/me"));
    expect(me.status).toBe(200);
    expect(await me.json()).toEqual({
      autoArchiveDefault: false,
      autoArchiveGraceHours: 24,
      user: {
        avatarUrl: expect.stringMatching(/^\/api\/people\/avatars\//),
        email: "person@sentry.io",
        emailVerified: true,
        isAdmin: false,
        name: "Dashboard User",
      },
    });
  });

  it("returns safe dashboard config signals", async () => {
    process.env["SENTRY_DSN"] = "https://public@example.ingest.sentry.io/1";
    process.env["SENTRY_ORG_SLUG"] = "sentry";
    const app = dashboard(appContext, {
      user: {
        email: "person@sentry.io",
        emailVerified: true,
      },
    });

    const response = await app.fetch(
      new Request("http://localhost/api/config"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get(DASHBOARD_VERSION_HEADER)).toBe(JUNIOR_VERSION);
    expect(response.headers.get(DASHBOARD_BUILD_HEADER)).toBe(
      dashboardClientBuildName(readDashboardClientManifest()),
    );
    expect(await response.json()).toEqual({
      allowedDomainCount: 1,
      authRequired: true,
      authPath: "/api/auth",
      basePath: "/",
      sentryThreadLinks: true,
      version: expect.stringMatching(/\S+/),
    });
  });

  it("rejects verified users outside the allowed Google hosted domain", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@example.com",
        emailVerified: true,
      },
    });

    const response = await app.fetch(
      new Request("http://localhost/api/runtime"),
    );

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "forbidden" });
  });

  it("rejects a session for a person who is not on the allowed emails", async () => {
    const context = patchConfig(appContext, {
      trust: { ...appContext.config.trust, allowedEmails: ["ana@sentry.io"] },
    });
    const status = async (email: string) =>
      (
        await dashboard(context, {
          user: { email, emailVerified: true },
        }).fetch(new Request("http://localhost/api/config"))
      ).status;

    expect(await status("ben@sentry.io")).toBe(403);
    expect(await status("ana@sentry.io")).toBe(200);
  });

  it("reports the allowed domains from core", async () => {
    process.env["JUNIOR_DASHBOARD_MOCK_CONVERSATIONS"] = "true";

    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io", "example.com"],
      auth: auth({
        user: {
          email: "person@sentry.io",
          emailVerified: true,
        },
      }),
    });

    const response = await app.fetch(
      new Request("http://localhost/api/config"),
    );

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      allowedDomainCount: 2,
      authRequired: true,
    });
  });
});
