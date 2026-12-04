import type { AppContext } from "@/app/context";
import { upsertIdentity } from "@/chat/identities/sql";
import { createPostgresJuniorSqlExecutor } from "@/db/postgres";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createDashboardApp } from "../src/app";
import type { DashboardSession } from "../src/auth";
import { DASHBOARD_QA_CONVERSATION_ID } from "../src/mock-reporting/fixtures";
import { readDashboardClientManifest } from "../src/public-assets";
import {
  auth,
  embeddedBootstrap,
  embeddedConversationDetail,
  resetDashboardEnv,
} from "./dashboard-test-helpers";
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

describe("dashboard shell routes", () => {
  useDatabase();
  beforeEach(() => {
    resetDashboardEnv();
  });

  afterEach(() => {
    resetDashboardEnv();
  });

  it("renders the authenticated ops deck shell", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@sentry.io",
        emailVerified: true,
      },
    });

    const response = await app.fetch(new Request("http://localhost/"));

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain("<title>Junior</title>");
    expect(html).toContain("Loading Junior");
    expect(html).toContain("junior-rainbow-flow");
    const client = readDashboardClientManifest();
    expect(html).toContain(`src="/_junior/dashboard/assets/${client.entry}"`);
    for (const file of client.imports) {
      expect(html).toContain(
        `<link rel="modulepreload" href="/_junior/dashboard/assets/${file}" />`,
      );
    }
    expect(html).toContain(
      `<link rel="stylesheet" href="/_junior/dashboard/assets/${client.stylesheet}" />`,
    );
    expect(client.fonts.length).toBeGreaterThan(0);
    for (const file of client.fonts) {
      expect(html).toContain(
        `<link rel="preload" href="/_junior/dashboard/assets/${file}" as="font" type="font/woff2" crossorigin />`,
      );
    }
    expect(html).not.toContain("<style>");
    expect(html).not.toContain("fonts.googleapis.com");
    expect(html).toContain("__JUNIOR_DASHBOARD_BASE_PATH__");
    expect(html).toContain(
      'content="width=device-width, initial-scale=1, maximum-scale=1, viewport-fit=cover, interactive-widget=resizes-content"',
    );
    expect(html).toContain('name="theme-color" content="#000000"');
    expect(html).toContain('href="/_junior/dashboard/manifest.webmanifest"');
    expect(html).toContain('href="/_junior/dashboard/icon-512.png"');
  });

  it("embeds the same core data that /api/me and /api/config return", async () => {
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
      user: {
        email: "person@sentry.io",
        emailVerified: true,
        name: "Person",
      },
    });

    const saved = await app.fetch(
      new Request("http://localhost/api/me", {
        body: JSON.stringify({ autoArchiveGraceHours: 12 }),
        headers: {
          "content-type": "application/json",
          origin: "http://localhost",
        },
        method: "PATCH",
      }),
    );
    expect(saved.status).toBe(200);

    const page = await app.fetch(new Request("http://localhost/conversations"));
    const me = await (
      await app.fetch(new Request("http://localhost/api/me"))
    ).json();
    const config = await app.fetch(new Request("http://localhost/api/config"));

    expect(me).toMatchObject({
      autoArchiveGraceHours: 12,
      user: {
        avatarUrl: expect.stringMatching(/^\/api\/people\/avatars\//),
        email: "person@sentry.io",
      },
    });
    expect(page.headers.get("cache-control")).toBe("no-store");
    expect(embeddedBootstrap(await page.text())).toEqual({
      config: await config.json(),
      me,
    });
  });

  it("ends a Conversation page with the response of its first detail read", async () => {
    // Mock reports serve a fixed detail, so both reads return the same one.
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth({ user: { email: "person@sentry.io", emailVerified: true } }),
      mockConversations: true,
    });
    const conversationId = encodeURIComponent(DASHBOARD_QA_CONVERSATION_ID);
    const path = `/api/conversations/${conversationId}?unreadPage=true&mailbox=true`;

    const page = await app.fetch(
      new Request(`http://localhost/conversations/${conversationId}`),
    );
    const html = await page.text();
    const read = await app.fetch(new Request(`http://localhost${path}`));

    expect(page.headers.get("cache-control")).toBe("no-store");
    const detail = embeddedConversationDetail(html);
    expect(detail?.path).toBe(path);
    expect(new Headers(detail?.headers)).toEqual(
      new Headers(
        [
          "x-junior-detail-version",
          "x-junior-conversation-version",
          "x-junior-version",
        ].flatMap((name): Array<[string, string]> => {
          const value = read.headers.get(name);
          return value === null ? [] : [[name, value]];
        }),
      ),
    );
    expect(read.headers.get("x-junior-detail-version")).toBeTruthy();
    // `generatedAt` is the time of each read.
    const { generatedAt: _embeddedAt, ...embedded } = JSON.parse(
      detail!.body,
    ) as Record<string, unknown>;
    const { generatedAt: _readAt, ...direct } = (await read.json()) as Record<
      string,
      unknown
    >;
    expect(embedded).toEqual(direct);
    // The fixture has markup, and with no `<` the script cannot end early.
    expect(detail!.body).toContain("</");
    const script = html.slice(html.lastIndexOf("<script>") + "<script>".length);
    expect(script.slice(0, script.indexOf("</script>"))).not.toContain("<");
  });

  it("leaves out a detail read that does not succeed", async () => {
    // Mock reports answer 404 for a Conversation they do not have, as the
    // API does for one that the viewer cannot read.
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth({ user: { email: "person@sentry.io", emailVerified: true } }),
      mockConversations: true,
    });

    const html = await (
      await app.fetch(
        new Request("http://localhost/conversations/local%3Ashell%3Amissing"),
      )
    ).text();

    expect(embeddedConversationDetail(html)).toBeUndefined();
    // The page reads the detail itself, and gets the same answer.
    expect(html).toContain("window.__JUNIOR_DASHBOARD_EARLY_DETAIL__();");
  });

  it("escapes viewer text in the embedded core data", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@sentry.io",
        emailVerified: true,
        name: "</script><script>alert(1)</script>",
      },
    });

    const html = await (
      await app.fetch(new Request("http://localhost/"))
    ).text();

    expect(html).not.toContain("</script><script>alert(1)");
    expect(embeddedBootstrap(html)).toMatchObject({
      me: { user: { name: "</script><script>alert(1)</script>" } },
    });
  });

  it("renders the shell without core data when the viewer read fails", async () => {
    // A pool of this test's own, ended, so the viewer read fails.
    const sql = createPostgresJuniorSqlExecutor({
      connectionString: appContext.config.sql.databaseUrl,
    });
    await sql.close();
    const app = dashboard(
      { ...appContext, sql },
      {
        user: {
          email: "person@sentry.io",
          emailVerified: true,
        },
      },
    );

    const response = await app.fetch(new Request("http://localhost/"));

    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("Loading Junior");
    expect(html).not.toContain("__JUNIOR_DASHBOARD_BOOTSTRAP__");
  });

  it("renders the configured agent name from the dashboard shell", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: "Marky",
      authRequired: false,
    });

    const shell = await app.fetch(new Request("http://localhost/"));
    const html = await shell.text();
    expect(html).toContain("<title>Marky</title>");
    expect(html).toContain("Loading Marky");
    expect(html).toContain('__JUNIOR_DASHBOARD_AGENT_NAME__ = "Marky"');
  });

  it("escapes the configured agent name in HTML and inline JavaScript", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: '</script><script>alert("xss")</script>',
      authRequired: false,
    });

    const response = await app.fetch(new Request("http://localhost/"));
    const html = await response.text();

    expect(html).not.toContain('</script><script>alert("xss")</script>');
    expect(html).toContain(
      "&lt;/script&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;",
    );
    expect(html).toContain("\\u003c/script>\\u003cscript>alert");
  });

  it("renders React Router dashboard page routes", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@sentry.io",
        emailVerified: true,
      },
    });

    for (const path of [
      "/code",
      "/code/00000000-0000-4000-8000-000000000003/changes",
      "/conversations",
      "/conversations/slack%3AC1%3A123",
      "/locations",
      "/locations/destination-1",
      "/people",
      "/people/person%40sentry.io",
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
      "/plugins/memory/memories",
      "/plugins/memory/memories/library",
    ]) {
      const response = await app.fetch(new Request(`http://localhost${path}`));

      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toContain("text/html");
      const html = await response.text();
      expect(html).toContain("<title>Junior</title>");
    }
  });

  it("does not serve retired dashboard page routes", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@sentry.io",
        emailVerified: true,
      },
    });

    for (const path of ["/chat/legacy-id"]) {
      const response = await app.fetch(new Request(`http://localhost${path}`));
      expect(response.status).toBe(404);
    }
  });

  it("serves content-hashed browser files without auth and caches them for a year", async () => {
    const app = dashboard(appContext, null);
    const assetResponse = (file: string) =>
      app.fetch(
        new Request(`http://localhost/_junior/dashboard/assets/${file}`),
      );

    const client = await assetResponse(readDashboardClientManifest().entry);
    expect(client.status).toBe(200);
    expect(client.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(client.headers.get("content-type")).toContain(
      "application/javascript",
    );
    const clientScript = await client.text();
    expect(clientScript).not.toMatch(/\bfrom\s*["']lucide-react["']/);
    const chunk = clientScript.match(/["']\.\/(chunks\/[^"']+\.js)["']/)?.[1];
    expect(chunk).toBeDefined();
    const chunkResponse = await assetResponse(chunk!);
    expect(chunkResponse.status).toBe(200);
    expect(chunkResponse.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    const { fonts, stylesheet } = readDashboardClientManifest();
    const styles = await assetResponse(stylesheet);
    expect(styles.status).toBe(200);
    expect(styles.headers.get("content-type")).toContain("text/css");
    const font = await assetResponse(fonts[0]!);
    expect(font.headers.get("content-type")).toBe("font/woff2");
    expect(await styles.text()).toContain(
      `url("/_junior/dashboard/assets/${fonts[0]}")`,
    );

    // A cached 404 would break an older deployment's files after a rollback.
    for (const file of [
      "client-AAAAAAAA.js",
      "chunks/missing-AAAAAAAA.js",
      "client.js",
    ]) {
      const missing = await assetResponse(file);
      expect(missing.status).toBe(404);
      expect(missing.headers.get("cache-control")).toBe("no-store");
    }
  });

  it("serves the official dashboard avatar with revalidation", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@sentry.io",
        emailVerified: true,
      },
    });

    const response = await app.fetch(
      new Request("http://localhost/_junior/dashboard/avatar.png"),
    );
    const installIcon = await app.fetch(
      new Request("http://localhost/_junior/dashboard/icon-512.png"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=0, must-revalidate",
    );
    expect(response.headers.get("content-type")).toBe("image/png");
    const avatarBytes = new Uint8Array(await response.arrayBuffer());
    const installBytes = new Uint8Array(await installIcon.arrayBuffer());
    expect(avatarBytes.byteLength).toBeGreaterThan(1_000);
    expect(avatarBytes).toEqual(installBytes);
  });

  it("serves fixed object images without auth and rejects unknown assets", async () => {
    const app = dashboard(appContext, null);
    const response = await app.fetch(
      new Request(
        "http://localhost/_junior/dashboard/object-icons/v1/git-pull-request-closed.png",
      ),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect([
      ...new Uint8Array(await response.arrayBuffer()).slice(0, 8),
    ]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    const missing = await app.fetch(
      new Request(
        "http://localhost/_junior/dashboard/object-icons/v1/not-an-icon.png",
      ),
    );
    expect(missing.status).toBe(404);
  });

  it("serves the dashboard favicon without auth noise", async () => {
    const app = dashboard(appContext, null);

    const response = await app.fetch(
      new Request("http://localhost/favicon.ico"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("image/png");
  });

  it("serves the installable shell manifest without auth", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: "Marky",
      allowedDomains: ["sentry.io"],
      auth: auth(null),
      basePath: "/ops",
    });

    const response = await app.fetch(
      new Request("http://localhost/_junior/dashboard/manifest.webmanifest"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=0, must-revalidate",
    );
    expect(response.headers.get("content-type")).toBe(
      "application/manifest+json",
    );
    expect(await response.json()).toEqual({
      background_color: "#000000",
      description: "Marky dashboard",
      display: "standalone",
      icons: [
        {
          purpose: "any",
          sizes: "512x512",
          src: "/_junior/dashboard/icon-512.png",
          type: "image/png",
        },
      ],
      name: "Marky",
      scope: "/ops",
      short_name: "Marky",
      start_url: "/ops",
      theme_color: "#000000",
    });
  });

  it("serves the notification service worker for the dashboard scope without auth", async () => {
    const app = createDashboardApp({
      app: appContext,
      agentName: "Junior",
      allowedDomains: ["sentry.io"],
      auth: auth(null),
      basePath: "/ops",
    });

    const response = await app.fetch(
      new Request("http://localhost/_junior/dashboard/sw.js"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/javascript; charset=utf-8",
    );
    expect(response.headers.get("service-worker-allowed")).toBe("/ops");
    const source = await response.text();
    expect(source).toContain('addEventListener("push"');
    expect(source).not.toContain('addEventListener("fetch"');
  });

  it("serves the install icon without auth", async () => {
    const app = dashboard(appContext, null);

    const response = await app.fetch(
      new Request("http://localhost/_junior/dashboard/icon-512.png"),
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe(
      "public, max-age=0, must-revalidate",
    );
    expect(response.headers.get("content-type")).toBe("image/png");
    expect((await response.arrayBuffer()).byteLength).toBeGreaterThan(1_000);
  });

  it("renders a browser-readable forbidden page for denied dashboard routes", async () => {
    const app = dashboard(appContext, {
      user: {
        email: "person@example.com",
        emailVerified: true,
      },
    });

    const response = await app.fetch(new Request("http://localhost/"));

    expect(response.status).toBe(403);
    expect(response.headers.get("content-type")).toContain("text/html");
    const html = await response.text();
    expect(html).toContain(
      `<link rel="stylesheet" href="/_junior/dashboard/assets/${readDashboardClientManifest().stylesheet}" />`,
    );
    expect(html).toContain("Access denied");
  });
});
