import { generateKeyPairSync } from "node:crypto";
import { mkdtemp } from "node:fs/promises";
import { createServer, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer } from "node:https";
import { tmpdir } from "node:os";
import path from "node:path";
import type { AddressInfo } from "node:net";
import nodeAdapter from "crossws/adapters/node";
import { eq } from "drizzle-orm";
import {
  Agent,
  getGlobalDispatcher,
  setGlobalDispatcher,
  WebSocket as UndiciWebSocket,
} from "undici";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { checkArtifactFileRequest } from "@/artifacts/edge";
import {
  ARTIFACT_OPEN_PATH,
  ARTIFACT_SIGN_IN_BLOCKED_MESSAGE,
} from "@/artifacts/open-path";
import {
  artifactPreviewSecret,
  PREVIEW_SECRET_HEADER,
} from "@/artifacts/preview";
import { createArtifactOpenRoute } from "@/artifacts/sign-in";
import { uploadArtifactFiles } from "@/artifacts/upload";
import type { AppContext } from "@/app/context-types";
import {
  juniorArtifactPreviews,
  juniorArtifacts,
  juniorArtifactVersions,
} from "@/db/schema/artifacts";
import {
  issueLeafCertificate,
  loadEgressCa,
} from "@/chat/sandbox/docker/certificates";
import {
  createLocalSandboxProvider,
  type LocalSandboxProvider,
} from "../fixtures/local-sandbox-provider";
import { createTestApp } from "../fixtures/test-app";
import { seedMcpThread } from "../fixtures/mcp-tools";
import { createTestBuild } from "../fixtures/test-build";
import { signedInViewer } from "../fixtures/user";

const BASE_URL = "https://junior.example.com";
const DOMAIN = "artifacts.test";
const HOST = `demo-x7k2.${DOMAIN}`;
const SESSION_SECONDS = 8 * 60 * 60;
const navigate = { "sec-fetch-mode": "navigate" };

async function createArtifactApp(sandbox?: LocalSandboxProvider) {
  vi.stubEnv("JUNIOR_BASE_URL", BASE_URL);
  vi.stubEnv("JUNIOR_ARTIFACTS_DOMAIN", DOMAIN);
  return await createTestApp({
    ...(sandbox ? { sandbox: { provider: sandbox } } : undefined),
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

/** Serve WebSocket upgrades with crossws, as Nitro does, on a free port. */
async function listenForSockets(
  options: Parameters<typeof nodeAdapter>[0],
  tls?: { cert: string; key: string },
): Promise<{ port: number; server: Server }> {
  const sockets = nodeAdapter(options);
  const respond = (_request: unknown, response: ServerResponse) =>
    response.end();
  const server = tls ? createHttpsServer(tls, respond) : createServer(respond);
  server.on("upgrade", (request, socket, head) => {
    void sockets.handleUpgrade(request, socket, head);
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  return { port: (server.address() as AddressInfo).port, server };
}

/** Open a WebSocket, and settle with its first message or its refusal. */
function firstMessage(
  url: string,
  init: { headers: Record<string, string>; protocols: string[] },
  send: string,
): Promise<{ data?: unknown; protocol?: string; refused?: true }> {
  const socket = new UndiciWebSocket(url, init);
  return new Promise((resolve) => {
    socket.addEventListener("open", () => socket.send(send));
    socket.addEventListener("message", (event) => {
      resolve({ data: event.data, protocol: socket.protocol });
      socket.close();
    });
    socket.addEventListener("error", () => resolve({ refused: true }));
  });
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
    const checkUrl = new URL(
      signedInResponse.headers.get("location")!,
      `https://${HOST}`,
    );
    const setCookie = signedInResponse.headers.get("set-cookie")!;
    expect(setCookie).toMatch(
      /^__Host-junior-artifact=[^;]+; Path=\/; Max-Age=28800; Secure; HttpOnly; SameSite=None; Partitioned$/,
    );
    const cookie = setCookie.split(";", 1)[0]!;

    // A browser that kept the cookie goes on to the page.
    const checked = await app.fetch(
      new Request(checkUrl, { headers: { ...navigate, cookie } }),
    );
    expect(checked.status).toBe(302);
    expect(checked.headers.get("location")).toBe("/charts?tab=2");

    // A browser that dropped it, such as Safari in a frame, gets a page that
    // tells the dashboard and links to a new tab, not another sign-in.
    const dropped = await app.fetch(
      new Request(checkUrl, { headers: navigate }),
    );
    expect(dropped.status).toBe(401);
    expect(dropped.headers.get("location")).toBeNull();
    const page = await dropped.text();
    expect(page).toContain(ARTIFACT_SIGN_IN_BLOCKED_MESSAGE);
    expect(page).toContain(`href="https://${HOST}/charts?tab=2"`);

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

  it("checks a request for an artifact's files at the edge with the host's session", async () => {
    const { app, context } = await createArtifactApp();
    const cookie = await signIn(context, app, HOST);
    const otherCookie = await signIn(context, app, `other-a1b2.${DOMAIN}`);
    const devCookie = await signIn(context, app, `dev--demo-x7k2.${DOMAIN}`);
    const options = {
      domain: DOMAIN,
      secret: context.config.secrets.juniorSecret!,
    };
    const check = async (url: string, headers: Record<string, string> = {}) =>
      (await checkArtifactFileRequest(new Request(url, { headers }), options))
        ?.status;
    const asset = `https://${HOST}/_a/demo-x7k2/assets/index-1a2b.js`;

    expect(await check(asset, { cookie })).toBeUndefined();
    expect(await check(asset)).toBe(401);
    expect(await check(asset, { cookie: otherCookie })).toBe(401);
    const [payload] = cookie.split("=")[1]!.split(".");
    expect(
      await check(asset, { cookie: `${cookie.split("=")[0]}=${payload}.AAAA` }),
    ).toBe(401);
    // A published host serves only its own artifact's files.
    expect(
      await check(`https://${HOST}/_a/other-a1b2/assets/index-1a2b.js`, {
        cookie,
      }),
    ).toBe(404);
    expect(
      await check(`https://junior.example.com/_a/demo-x7k2/x.js`, { cookie }),
    ).toBe(404);
    // A dev host needs its own session, on any path of its dev server.
    const devAsset = `https://dev--demo-x7k2.${DOMAIN}/_a/vite.js`;
    expect(await check(devAsset, { cookie: devCookie })).toBeUndefined();
    expect(await check(devAsset, { cookie })).toBe(401);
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
    // The CDN keeps the published host's hashed files, and nothing else.
    expect(script.headers.get("cdn-cache-control")).toBe(
      "public, max-age=31536000, immutable",
    );
    expect(page.headers.get("cdn-cache-control")).toBeNull();
    const icon = await get("/_a/demo-x7k2/favicon.svg");
    expect(icon.headers.get("cache-control")).toBe("private, no-cache");
    expect(icon.headers.get("cdn-cache-control")).toBeNull();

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

  it("serves a saved version or the draft build on its own host to people who can read the dev preview's Conversation", async () => {
    const { app, context } = await createArtifactApp();
    const slug = "demo-x7k2";
    const versionHost = `aaaaaaa--${slug}.${DOMAIN}`;
    await publish(context, slug, "a".repeat(40), {
      "assets/index-1a2b.js": "console.log(1)",
      "index.html": "<h1>first</h1>",
    });
    await publish(context, slug, "b".repeat(40), {
      "index.html": "<h1>second</h1>",
    });
    for (const [conversationId, email] of [
      ["c-ada", "ada@example.com"],
      ["c-grace", "grace@example.com"],
    ] as const) {
      await seedMcpThread(context, {
        conversationId,
        email,
        title: email,
        visibility: "private",
      });
    }
    const db = context.sql.db();
    await db.insert(juniorArtifactPreviews).values({
      conversationId: "c-ada",
      sandboxId: "sbx-1",
      slug,
      updatedAt: new Date(),
      upstreamUrl: "https://sb-1.vercel.run",
    });
    const get = async (host: string, path: string) =>
      await app.fetch(
        new Request(`https://${host}${path}`, {
          headers: { cookie: await signIn(context, app, host) },
        }),
      );

    // The first version serves on its host while the second is published.
    const page = await get(versionHost, "/");
    expect(await page.text()).toBe("<h1>first</h1>");
    expect(page.headers.get("content-security-policy")).toBe(
      `frame-ancestors 'self' ${BASE_URL}`,
    );
    const versionScript = await get(
      versionHost,
      `/_a/${slug}/assets/index-1a2b.js`,
    );
    expect(await versionScript.text()).toBe("console.log(1)");
    // Only the Thread's readers may see a saved version, so the CDN
    // never keeps its files.
    expect(versionScript.headers.get("cdn-cache-control")).toBeNull();
    expect((await get(`ccccccc--${slug}.${DOMAIN}`, "/")).status).toBe(404);

    // The draft build serves at the host of its tree, to the same people.
    const draftHost = `ddddddd--${slug}.${DOMAIN}`;
    const draftManifest = await uploadArtifactFiles({
      files: [
        {
          body: new TextEncoder().encode("<h1>draft</h1>"),
          path: "index.html",
        },
      ],
      slug,
      storage: context.attachmentStorage,
    });
    await db
      .update(juniorArtifactPreviews)
      .set({
        draftBuildManifest: draftManifest,
        draftBuildStartedAt: new Date(),
        draftBuildTree: "d".repeat(40),
      })
      .where(eq(juniorArtifactPreviews.slug, slug));
    expect(await (await get(draftHost, "/")).text()).toBe("<h1>draft</h1>");

    // Unpublished, a version still serves only in its Thread.
    await db
      .update(juniorArtifactVersions)
      .set({ published: false })
      .where(eq(juniorArtifactVersions.slug, slug));
    expect((await get(versionHost, "/")).status).toBe(200);
    await db
      .update(juniorArtifactPreviews)
      .set({ conversationId: "c-grace" })
      .where(eq(juniorArtifactPreviews.slug, slug));
    expect((await get(versionHost, "/")).status).toBe(404);
    expect((await get(draftHost, "/")).status).toBe(404);
  });

  it("proxies a dev host to the dev server of a preview whose Conversation the viewer can read", async () => {
    const sandbox = createLocalSandboxProvider();
    onTestFinished(() => sandbox.close());
    // The Thread's sandbox, where the dev server runs.
    const session = await sandbox.createSession({
      name: "sbx-1",
      timeoutMs: 60_000,
    });
    const { app, context } = await createArtifactApp(sandbox);
    const slug = "demo-x7k2";
    const devHost = `dev--${slug}.${DOMAIN}`;
    const db = context.sql.db();
    await db.insert(juniorArtifacts).values({ createdAt: new Date(), slug });
    for (const [conversationId, email] of [
      ["c-ada", "ada@example.com"],
      ["c-grace", "grace@example.com"],
    ] as const) {
      await seedMcpThread(context, {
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

    const viewedAt = Date.now();
    const page = await get();
    expect(page.status).toBe(200);
    expect(await page.text()).toBe("<h1>dev</h1>");
    // Viewing keeps the sandbox running for 10 more minutes.
    expect(sandbox.keptRunningUntil("sbx-1")).toBeGreaterThanOrEqual(
      viewedAt + 10 * 60_000,
    );
    expect(page.headers.get("set-cookie")).toBeNull();
    expect(page.headers.get("content-encoding")).toBeNull();
    // Only the dashboard may frame the preview.
    expect(page.headers.get("content-security-policy")).toBe(
      `frame-ancestors 'self' ${BASE_URL}`,
    );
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

    // A preview in a Thread that Ada cannot read is not found.
    await db
      .update(juniorArtifactPreviews)
      .set({ conversationId: "c-grace" })
      .where(eq(juniorArtifactPreviews.slug, slug));
    expect((await get()).status).toBe(404);
    expect(devServer).toHaveBeenCalledTimes(1);

    await db
      .update(juniorArtifactPreviews)
      .set({ conversationId: "c-ada" })
      .where(eq(juniorArtifactPreviews.slug, slug));
    // A dev server that exited leaves nothing on the port. The page says
    // how to start it again, and Vite's client keeps polling the 503.
    devServer.mockResolvedValue(
      new Response("This sandbox isn't listening", { status: 502 }),
    );
    const exited = await get();
    expect(exited.status).toBe(503);
    expect(await exited.text()).toContain(
      `<a href="${BASE_URL}/conversations/c-ada" target="_top">`,
    );
    devServer.mockRejectedValue(new TypeError("fetch failed"));
    expect((await get()).status).toBe(503);

    // Viewing never starts a stopped sandbox. A new start moves updatedAt,
    // so the next request checks the sandbox again.
    await session.stop();
    await db
      .update(juniorArtifactPreviews)
      .set({ updatedAt: new Date(Date.now() + 1000) })
      .where(eq(juniorArtifactPreviews.slug, slug));
    const calls = devServer.mock.calls.length;
    const stopped = await get();
    expect(stopped.status).toBe(503);
    // The dashboard's panel frames it.
    expect(stopped.headers.get("content-security-policy")).toBe(
      `frame-ancestors 'self' ${BASE_URL}`,
    );
    expect(stopped.headers.get("x-frame-options")).toBeNull();
    expect(devServer).toHaveBeenCalledTimes(calls);
  });

  it("relays a dev host's WebSocket to the dev server with the preview's secret", async () => {
    const sandbox = createLocalSandboxProvider();
    onTestFinished(() => sandbox.close());
    await sandbox.createSession({ name: "sbx-1", timeoutMs: 60_000 });
    const { app, context } = await createArtifactApp(sandbox);
    const slug = "demo-x7k2";
    const devHost = `dev--${slug}.${DOMAIN}`;
    await context.sql
      .db()
      .insert(juniorArtifacts)
      .values({ createdAt: new Date(), slug });
    await seedMcpThread(context, {
      conversationId: "c-ada",
      email: "ada@example.com",
      title: "Ada",
      visibility: "private",
    });
    const preview = { sandboxId: "sbx-1", slug };
    const cookie = await signIn(context, app, devHost);
    const secret = artifactPreviewSecret(context, preview);

    // The sandbox's dev server, which is outside Junior, behind TLS like a
    // sandbox URL. It accepts only the preview's secret and echoes frames.
    const ca = await loadEgressCa(
      await mkdtemp(path.join(tmpdir(), "junior-preview-ca-")),
    );
    const key = generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    }).privateKey;
    const upgrades: Request[] = [];
    const devServer = await listenForSockets(
      {
        hooks: {
          upgrade(request) {
            upgrades.push(request);
            if (request.headers.get(PREVIEW_SECRET_HEADER) !== secret) {
              throw new Response("Forbidden", { status: 403 });
            }
            // Like Vite, it picks the first subprotocol.
            const protocol = request.headers.get("sec-websocket-protocol");
            return protocol
              ? {
                  headers: {
                    "sec-websocket-protocol": protocol.split(",")[0]!,
                  },
                }
              : undefined;
          },
          message(peer, message) {
            peer.send(`echo ${message.text()}`);
          },
        },
      },
      {
        cert: issueLeafCertificate(ca, "localhost", key),
        key: key.export({ format: "pem", type: "pkcs8" }).toString(),
      },
    );
    await context.sql
      .db()
      .insert(juniorArtifactPreviews)
      .values({
        ...preview,
        conversationId: "c-ada",
        updatedAt: new Date(),
        upstreamUrl: `https://localhost:${devServer.port}`,
      });
    const dispatcher = getGlobalDispatcher();
    setGlobalDispatcher(new Agent({ connect: { ca: ca.certPem } }));
    // Junior, as Nitro serves it on the dev host.
    const junior = await listenForSockets({
      resolve: async (request) => {
        const url = new URL(request.url);
        const response = await app.fetch(
          new Request(`https://${devHost}${url.pathname}${url.search}`, {
            headers: request.headers,
          }),
        );
        return (response as Response & { crossws?: object }).crossws ?? {};
      },
    });
    try {
      const socketUrl = `ws://127.0.0.1:${junior.port}/?token=t`;
      expect(
        await firstMessage(
          socketUrl,
          { headers: { cookie }, protocols: ["vite-hmr"] },
          "hi",
        ),
      ).toEqual({ data: "echo hi", protocol: "vite-hmr" });
      expect(new URL(upgrades[0]!.url).search).toBe("?token=t");
      expect(upgrades[0]!.headers.get("cookie")).toBeNull();

      // Without a session, Junior refuses the upgrade.
      expect(
        await firstMessage(
          socketUrl,
          { headers: {}, protocols: ["vite-hmr"] },
          "hi",
        ),
      ).toEqual({ refused: true });
      expect(upgrades).toHaveLength(1);

      // A stopped dev server refuses it too.
      devServer.server.close();
      expect(
        await firstMessage(
          socketUrl,
          { headers: { cookie }, protocols: ["vite-hmr"] },
          "hi",
        ),
      ).toEqual({ refused: true });
    } finally {
      setGlobalDispatcher(dispatcher);
      junior.server.closeAllConnections();
      devServer.server.closeAllConnections();
      junior.server.close();
      devServer.server.close();
    }
  });
});
