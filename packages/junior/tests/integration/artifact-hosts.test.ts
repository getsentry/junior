import { eq } from "drizzle-orm";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ARTIFACT_OPEN_PATH,
  createArtifactOpenRoute,
} from "@/artifacts/sign-in";
import {
  artifactPreviewSecret,
  PREVIEW_SECRET_HEADER,
} from "@/artifacts/preview";
import { uploadArtifactFiles } from "@/artifacts/upload";
import type { AppContext } from "@/app/context-types";
import {
  juniorArtifactPreviews,
  juniorArtifacts,
  juniorArtifactVersions,
} from "@/db/schema/artifacts";
import { createTestApp } from "../fixtures/test-app";
import { seedMcpConversation } from "../fixtures/mcp-tools";
import { createTestBuild } from "../fixtures/test-build";
import { signedInViewer } from "../fixtures/user";

const BASE_URL = "https://junior.example.com";
const DOMAIN = "artifacts.test";
const HOST = `demo-x7k2.${DOMAIN}`;
const SESSION_SECONDS = 8 * 60 * 60;
const navigate = { "sec-fetch-mode": "navigate" };

async function createArtifactApp() {
  vi.stubEnv("JUNIOR_BASE_URL", BASE_URL);
  vi.stubEnv("JUNIOR_ARTIFACTS_DOMAIN", DOMAIN);
  return await createTestApp({
    build: await createTestBuild({
      createDashboardApp: () => ({
        fetch: () => new Response("dashboard", { status: 200 }),
      }),
    }),
    dashboard: { authRequired: false },
  });
}

async function signIn(
  context: AppContext,
  app: { fetch(request: Request): Promise<Response> | Response },
  host: string,
): Promise<string> {
  const open = createArtifactOpenRoute(context, DOMAIN, SESSION_SECONDS);
  const viewer = await signedInViewer(context, "ada@example.com");
  const minted = await open.handler(
    new Request(`${BASE_URL}${ARTIFACT_OPEN_PATH}?host=${host}&next=/`),
    viewer,
  );
  const response = await app.fetch(
    new Request(minted.headers.get("location")!),
  );
  return response.headers.get("set-cookie")!.split(";", 1)[0]!;
}

async function publish(
  context: AppContext,
  slug: string,
  commitSha: string,
  files: Record<string, string>,
): Promise<void> {
  const manifest = await uploadArtifactFiles({
    files: Object.entries(files).map(([path, text]) => ({
      body: new TextEncoder().encode(text),
      path,
    })),
    slug,
    storage: context.attachmentStorage,
  });
  const db = context.sql.db();
  const createdAt = new Date();
  await db
    .insert(juniorArtifacts)
    .values({ createdAt, slug })
    .onConflictDoNothing();
  await db
    .update(juniorArtifactVersions)
    .set({ published: false })
    .where(eq(juniorArtifactVersions.slug, slug));
  await db
    .insert(juniorArtifactVersions)
    .values({ commitSha, createdAt, manifest, published: true, slug });
}

describe("artifact hosts", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("signs a dashboard user in to one artifact host with a single-use code", async () => {
    const { app, context } = await createArtifactApp();
    const open = createArtifactOpenRoute(context, DOMAIN, SESSION_SECONDS);
    const viewer = await signedInViewer(context, "ada@example.com");

    // A page load without a session goes to the dashboard to sign in.
    const first = await app.fetch(
      new Request(`https://${HOST}/charts?tab=2`, { headers: navigate }),
    );
    expect(first.status).toBe(302);
    const openUrl = new URL(first.headers.get("location")!);
    expect(`${openUrl.origin}${openUrl.pathname}`).toBe(
      `${BASE_URL}${ARTIFACT_OPEN_PATH}`,
    );
    expect(openUrl.searchParams.get("next")).toBe("/charts?tab=2");

    const minted = await open.handler(new Request(openUrl), viewer);
    expect(minted.status).toBe(302);
    const callbackUrl = new URL(minted.headers.get("location")!);
    expect(callbackUrl.host).toBe(HOST);

    const signedInResponse = await app.fetch(
      new Request(callbackUrl, { headers: navigate }),
    );
    expect(signedInResponse.status).toBe(302);
    expect(signedInResponse.headers.get("location")).toBe("/charts?tab=2");
    const setCookie = signedInResponse.headers.get("set-cookie")!;
    expect(setCookie).toMatch(
      /^__Host-junior-artifact=[^;]+; Path=\/; Max-Age=28800; Secure; HttpOnly; SameSite=None; Partitioned$/,
    );
    const cookie = setCookie.split(";", 1)[0]!;

    // Signed in: the host answers itself and never reaches the dashboard.
    // Nothing is published yet.
    const signedIn = await app.fetch(
      new Request(`https://${HOST}/`, { headers: { cookie } }),
    );
    expect(signedIn.status).toBe(404);
    expect(await signedIn.text()).not.toBe("dashboard");

    // The code works once. A second callback starts sign-in over.
    const reused = await app.fetch(
      new Request(callbackUrl, { headers: navigate }),
    );
    expect(reused.headers.get("set-cookie")).toBeNull();
    expect(reused.headers.get("location")).toContain(ARTIFACT_OPEN_PATH);
  });

  it("refuses a session from another artifact host and asset requests without one", async () => {
    const { app, context } = await createArtifactApp();
    const open = createArtifactOpenRoute(context, DOMAIN, SESSION_SECONDS);
    const viewer = await signedInViewer(context, "ada@example.com");
    const other = `other-a1b2.${DOMAIN}`;
    const minted = await open.handler(
      new Request(`${BASE_URL}${ARTIFACT_OPEN_PATH}?host=${other}&next=/`),
      viewer,
    );
    // A code for one host does not sign in on another.
    const wrongHost = new URL(minted.headers.get("location")!);
    wrongHost.host = HOST;
    const crossHost = await app.fetch(new Request(wrongHost));
    expect(crossHost.headers.get("set-cookie")).toBeNull();

    const signedInResponse = await app.fetch(
      new Request(minted.headers.get("location")!),
    );
    const otherCookie = signedInResponse.headers
      .get("set-cookie")!
      .split(";", 1)[0]!;

    const asset = await app.fetch(
      new Request(`https://${HOST}/_a/demo-x7k2/index.js`, {
        headers: { cookie: otherCookie, "sec-fetch-mode": "no-cors" },
      }),
    );
    expect(asset.status).toBe(401);

    const outside = await open.handler(
      new Request(`${BASE_URL}${ARTIFACT_OPEN_PATH}?host=evil.example&next=/`),
      viewer,
    );
    expect(outside.status).toBe(404);
  });

  it("serves the published version of an artifact", async () => {
    const { app, context } = await createArtifactApp();
    const cookie = await signIn(context, app, HOST);
    const get = (path: string, headers: Record<string, string> = {}) =>
      app.fetch(
        new Request(`https://${HOST}${path}`, {
          headers: { cookie, ...headers },
        }),
      );
    await publish(context, "demo-x7k2", "a".repeat(40), {
      "assets/index-1a2b.js": "console.log(1)",
      "favicon.svg": "<svg/>",
      "index.html": "<h1>first</h1>",
    });

    const page = await get("/");
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<h1>first</h1>");
    expect(page.headers.get("content-type")).toBe("text/html; charset=utf-8");
    expect(page.headers.get("cache-control")).toBe("private, no-cache");
    expect(page.headers.get("content-security-policy")).toBe(
      `frame-ancestors 'self' ${BASE_URL}`,
    );

    const script = await get("/_a/demo-x7k2/assets/index-1a2b.js");
    expect(await script.text()).toBe("console.log(1)");
    expect(script.headers.get("content-type")).toBe(
      "text/javascript; charset=utf-8",
    );
    expect(script.headers.get("cache-control")).toBe(
      "private, max-age=31536000, immutable",
    );
    const icon = await get("/_a/demo-x7k2/favicon.svg");
    expect(icon.headers.get("cache-control")).toBe("private, no-cache");

    // A browser that still has the file revalidates without a download.
    const revalidated = await get("/", {
      "if-none-match": page.headers.get("etag")!,
    });
    expect(revalidated.status).toBe(304);

    const missing = await Promise.all(
      [
        "/_a/demo-x7k2/missing.js",
        "/_a/other-a1b2/assets/index-1a2b.js",
        "/charts",
      ].map(async (path) => (await get(path)).status),
    );
    expect(missing).toEqual([404, 404, 404]);

    // A new publish replaces `/`, and revalidation picks it up.
    await publish(context, "demo-x7k2", "b".repeat(40), {
      "index.html": "<h1>second</h1>",
    });
    const republished = await get("/", {
      "if-none-match": page.headers.get("etag")!,
    });
    expect(await republished.text()).toBe("<h1>second</h1>");

    // Unpublished, the artifact serves nothing.
    await context.sql
      .db()
      .update(juniorArtifactVersions)
      .set({ published: false })
      .where(eq(juniorArtifactVersions.slug, "demo-x7k2"));
    expect((await get("/")).status).toBe(404);
  });

  it("proxies a dev host to the dev server of a preview whose Conversation the viewer can read", async () => {
    const { app, context } = await createArtifactApp();
    const slug = "demo-x7k2";
    const devHost = `dev--${slug}.${DOMAIN}`;
    const db = context.sql.db();
    await db.insert(juniorArtifacts).values({ createdAt: new Date(), slug });
    for (const [conversationId, email] of [
      ["c-ada", "ada@example.com"],
      ["c-grace", "grace@example.com"],
    ] as const) {
      await seedMcpConversation(context, {
        conversationId,
        email,
        title: email,
        visibility: "private",
      });
    }
    const preview = { sandboxId: "sbx-1", slug };
    await db.insert(juniorArtifactPreviews).values({
      ...preview,
      conversationId: "c-ada",
      updatedAt: new Date(),
      upstreamUrl: "https://sb-1.vercel.run",
    });
    const cookie = await signIn(context, app, devHost);
    // The sandbox's dev server, which is outside Junior.
    const devServer = vi.spyOn(globalThis, "fetch").mockImplementation(
      async () =>
        new Response("<h1>dev</h1>", {
          headers: {
            "content-encoding": "gzip",
            "content-type": "text/html",
            "set-cookie": "vite=1",
          },
        }),
    );
    const get = () =>
      app.fetch(
        new Request(`https://${devHost}/artifacts/${slug}/?step=2`, {
          headers: { cookie, [PREVIEW_SECRET_HEADER]: "made-up" },
        }),
      );

    const page = await get();
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<h1>dev</h1>");
    expect(page.headers.get("set-cookie")).toBeNull();
    expect(page.headers.get("content-encoding")).toBeNull();
    const [target, init] = devServer.mock.calls[0]!;
    expect(String(target)).toBe(
      `https://sb-1.vercel.run/artifacts/${slug}/?step=2`,
    );
    // The dev server gets the preview's secret, never the session cookie.
    const sent = new Headers(init?.headers);
    expect(sent.get(PREVIEW_SECRET_HEADER)).toBe(
      artifactPreviewSecret(context, preview),
    );
    expect(sent.get("cookie")).toBeNull();

    // Hot reload sockets are not proxied yet.
    const socket = await app.fetch(
      new Request(`https://${devHost}/?token=t`, {
        headers: { cookie, connection: "Upgrade", upgrade: "websocket" },
      }),
    );
    expect(socket.status).toBe(404);
    expect(devServer).toHaveBeenCalledTimes(1);

    // A preview in a Conversation that Ada cannot read is not found.
    await db
      .update(juniorArtifactPreviews)
      .set({ conversationId: "c-grace" })
      .where(eq(juniorArtifactPreviews.slug, slug));
    expect((await get()).status).toBe(404);
    expect(devServer).toHaveBeenCalledTimes(1);

    // A stopped sandbox drops the connection.
    await db
      .update(juniorArtifactPreviews)
      .set({ conversationId: "c-ada" })
      .where(eq(juniorArtifactPreviews.slug, slug));
    devServer.mockRejectedValue(new TypeError("fetch failed"));
    expect((await get()).status).toBe(502);
  });
});
