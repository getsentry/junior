/**
 * Dev previews of artifacts. An artifact's dev server runs in the sandbox of
 * one Conversation, and `dev--<slug>.<artifact domain>` proxies to it for the
 * people who can read that Conversation. The sandbox port is public, so the
 * dev server answers only requests with the preview's secret, which only this
 * proxy sends. junior-artifacts' `pnpm dev:preview` owns that check.
 */
import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { WebSocket } from "undici";
import type { AppContext } from "@/app/context-types";
import { getDashboardThreadLink } from "@/chat/dashboard-link";
import { threadVisibleTo } from "@/threads/membership";
import type { JuniorSqlDatabase } from "@/db/db";
import { juniorArtifactPreviews } from "@/db/schema/artifacts";
import { juniorThreads } from "@/db/schema/threads";
import {
  isWebSocketUpgrade,
  upgradeWebSocket,
  type WebSocketHooks,
  type WebSocketPeer,
} from "@/app/websocket-upgrades";
import { notRunningPage } from "./preview-page";
import { readArtifactSession } from "./sign-in";

/** The request header that carries the preview's secret to the dev server. */
export const PREVIEW_SECRET_HEADER = "x-junior-preview-secret";
const SECRET_CONTEXT = "junior-artifact-preview";

// Hop-by-hop headers, and the headers that must not reach the dev server:
// the artifact session cookie, and a secret that the browser made up.
const DROPPED_REQUEST_HEADERS = [
  "connection",
  "cookie",
  "host",
  "keep-alive",
  "proxy-authorization",
  "te",
  "trailer",
  "transfer-encoding",
  "upgrade",
  PREVIEW_SECRET_HEADER,
];
// fetch decodes the body, so its encoding and length no longer apply. The dev
// server sets no cookie on the artifact host.
const DROPPED_RESPONSE_HEADERS = [
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "set-cookie",
  "transfer-encoding",
];

type PreviewApp = Pick<
  AppContext,
  "config" | "sandboxProvider" | "sql" | "state"
>;

type VisiblePreview = Pick<
  typeof juniorArtifactPreviews.$inferSelect,
  | "checkoutPath"
  | "conversationId"
  | "reopenStatus"
  | "reopenUpdatedAt"
  | "sandboxId"
  | "slug"
  | "updatedAt"
  | "upstreamUrl"
>;

// A viewer keeps the sandbox running this long after their last request.
const KEEP_RUNNING_MS = 10 * 60_000;
// One sandbox check stands this long, so the many requests of a page share it.
const SANDBOX_CHECK_TTL_MS = 60_000;

/**
 * Return the secret of one preview. It changes with the sandbox, so a
 * preview in a new sandbox never accepts the secret of an old one.
 */
export function artifactPreviewSecret(
  app: Pick<AppContext, "config">,
  preview: { sandboxId: string; slug: string },
): string {
  const secret = app.config.secrets.juniorSecret;
  if (!secret) {
    throw new Error("Cannot sign artifact previews without JUNIOR_SECRET");
  }
  return createHmac("sha256", secret)
    .update(`${SECRET_CONTEXT}:${preview.slug}:${preview.sandboxId}`)
    .digest("base64url");
}

/** Read an artifact's preview when the viewer can read its Conversation. */
export async function readVisibleArtifactPreview(
  db: JuniorSqlDatabase,
  slug: string,
  viewerUserId: string,
): Promise<VisiblePreview | undefined> {
  const [row] = await db
    .db()
    .select({
      checkoutPath: juniorArtifactPreviews.checkoutPath,
      conversationId: juniorArtifactPreviews.conversationId,
      reopenStatus: juniorArtifactPreviews.reopenStatus,
      reopenUpdatedAt: juniorArtifactPreviews.reopenUpdatedAt,
      sandboxId: juniorArtifactPreviews.sandboxId,
      slug: juniorArtifactPreviews.slug,
      updatedAt: juniorArtifactPreviews.updatedAt,
      upstreamUrl: juniorArtifactPreviews.upstreamUrl,
    })
    .from(juniorArtifactPreviews)
    .innerJoin(
      juniorThreads,
      eq(juniorThreads.conversationId, juniorArtifactPreviews.conversationId),
    )
    .where(
      and(
        eq(juniorArtifactPreviews.slug, slug),
        threadVisibleTo(juniorThreads, viewerUserId),
      ),
    );
  return row;
}

// Only these close codes may be sent. The others, such as 1006 for a dropped
// connection, become 1011.
function sendableCloseCode(code: number): number {
  return code === 1000 || (code >= 3000 && code <= 4999) ? code : 1011;
}

/**
 * Relay one browser WebSocket to the dev server, with the preview's secret
 * and the browser's subprotocols, such as Vite's `vite-hmr`. Junior connects
 * to the dev server first, so the browser gets the subprotocol that the dev
 * server chose, or a 502 when it is not running.
 */
function proxySocket(
  target: URL,
  secret: string,
  request: Request,
): WebSocketHooks {
  const protocols = (request.headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((protocol) => protocol.trim())
    .filter(Boolean);
  let upstream: WebSocket | undefined;
  let browser: WebSocketPeer | undefined;
  // Frames from the dev server before the browser's socket opens.
  const early: unknown[] = [];
  return {
    async upgrade() {
      // Undici's WebSocket, because the global one sends no headers.
      const socket = new WebSocket(target, {
        headers: { [PREVIEW_SECRET_HEADER]: secret },
        protocols,
      });
      socket.binaryType = "arraybuffer";
      socket.addEventListener("message", (event) =>
        browser ? browser.send(event.data) : early.push(event.data),
      );
      const opened = await new Promise<boolean>((resolve) => {
        socket.addEventListener("open", () => resolve(true));
        // A failed connection also ends in a close event.
        socket.addEventListener("close", (event) => {
          resolve(false);
          browser?.close(sendableCloseCode(event.code), event.reason);
        });
      });
      if (!opened) {
        throw new Response("The dev preview is not running.", { status: 502 });
      }
      upstream = socket;
      return socket.protocol
        ? { headers: { "sec-websocket-protocol": socket.protocol } }
        : undefined;
    },
    open(peer) {
      browser = peer;
      for (const data of early.splice(0)) peer.send(data);
    },
    message(_peer, message) {
      upstream?.send(message.rawData);
    },
    close() {
      upstream?.close();
    },
  };
}

/**
 * Report whether a preview's sandbox runs, and keep it running while people
 * view the preview. Viewing never starts a stopped sandbox: only
 * openArtifactPreview and the start operation do, and they also move
 * `updatedAt`, which starts a new check.
 */
export async function previewSandboxRuns(
  app: PreviewApp,
  preview: VisiblePreview,
): Promise<boolean> {
  const key = `artifact-preview:runs:${preview.slug}:${preview.sandboxId}:${preview.updatedAt.getTime()}`;
  const checked = await app.state.get(key);
  if (typeof checked === "boolean") return checked;
  const runs = await app.sandboxProvider.keepRunningUntil({
    name: preview.sandboxId,
    untilMs: Date.now() + KEEP_RUNNING_MS,
  });
  await app.state.set(key, runs, SANDBOX_CHECK_TTL_MS);
  return runs;
}

function notFound(): Response {
  return new Response("Not Found", {
    status: 404,
    headers: { "cache-control": "no-store" },
  });
}

/**
 * Proxy one request on a signed-in dev host to the artifact's dev server. A
 * viewer who cannot read the preview's Conversation gets the same 404 as a
 * missing preview.
 */
export async function serveArtifactPreview(args: {
  app: PreviewApp;
  /** The only other origin that may frame the preview. */
  dashboardOrigin: string;
  request: Request;
  slug: string;
}): Promise<Response> {
  const { app, request } = args;
  const url = new URL(request.url);
  const session = readArtifactSession(app, request, url.host.toLowerCase());
  if (!session)
    throw new Error("Artifact sign-in let a request through without a session");
  const preview = await readVisibleArtifactPreview(
    app.sql,
    args.slug,
    session.userId,
  );
  if (!preview) return notFound();
  const notRunning = () =>
    notRunningPage({
      botName: app.config.bot.name,
      conversationUrl: getDashboardThreadLink(app, preview.conversationId),
      dashboardOrigin: args.dashboardOrigin,
    });
  if (!(await previewSandboxRuns(app, preview))) return notRunning();
  if (isWebSocketUpgrade(request)) {
    const target = new URL(`${url.pathname}${url.search}`, preview.upstreamUrl);
    target.protocol = "wss:";
    return upgradeWebSocket(
      proxySocket(target, artifactPreviewSecret(app, preview), request),
    );
  }
  const headers = new Headers(request.headers);
  for (const name of DROPPED_REQUEST_HEADERS) headers.delete(name);
  headers.set(PREVIEW_SECRET_HEADER, artifactPreviewSecret(app, preview));
  const target = new URL(`${url.pathname}${url.search}`, preview.upstreamUrl);
  // Node needs `duplex` for a streamed body, which the DOM type lacks.
  const init: RequestInit & { duplex?: "half" } = {
    headers,
    method: request.method,
    redirect: "manual",
    signal: request.signal,
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
    init.duplex = "half";
  }
  let upstream: Response;
  try {
    upstream = await fetch(target, init);
  } catch (error) {
    if (request.signal.aborted) throw error;
    // The sandbox stopped since the check, or its dev server exited.
    return notRunning();
  }
  // The sandbox's proxy answers 502 when nothing listens on the port.
  if (upstream.status === 502) {
    await upstream.body?.cancel();
    return notRunning();
  }
  const responseHeaders = new Headers(upstream.headers);
  for (const name of DROPPED_RESPONSE_HEADERS) responseHeaders.delete(name);
  // A second policy adds to any that the dev server sets.
  responseHeaders.append(
    "content-security-policy",
    `frame-ancestors 'self' ${args.dashboardOrigin}`,
  );
  return new Response(upstream.body, {
    headers: responseHeaders,
    status: upstream.status,
    statusText: upstream.statusText,
  });
}
