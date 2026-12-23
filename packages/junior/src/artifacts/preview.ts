import { createHmac } from "node:crypto";
import { and, eq } from "drizzle-orm";
import { WebSocket } from "undici";
import type { SandboxContext } from "@/chat/sandbox/context";
import type { BaseContext } from "@/base-context";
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

export const PREVIEW_SECRET_HEADER = "x-junior-preview-secret";
const SECRET_CONTEXT = "junior-artifact-preview";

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
const DROPPED_RESPONSE_HEADERS = [
  "connection",
  "content-encoding",
  "content-length",
  "keep-alive",
  "set-cookie",
  "transfer-encoding",
];

type PreviewApp = Pick<BaseContext, "config" | "sql" | "state"> &
  SandboxContext;

type VisiblePreview = {
  checkoutPath: string | null;
  threadId: string;
  draftBuildTree: string | null;
  sandboxId: string;
  slug: string;
  updatedAt: Date;
  upstreamUrl: string;
};

const KEEP_RUNNING_MS = 10 * 60_000;
const SANDBOX_CHECK_TTL_MS = 60_000;

export function artifactPreviewSecret(
  app: Pick<BaseContext, "config">,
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

export async function readVisibleArtifactPreview(
  db: JuniorSqlDatabase,
  slug: string,
  viewerUserId: string,
): Promise<VisiblePreview | undefined> {
  const [row] = await db
    .db()
    .select({
      checkoutPath: juniorArtifactPreviews.checkoutPath,
      threadId: juniorArtifactPreviews.threadId,
      draftBuildTree: juniorArtifactPreviews.draftBuildTree,
      sandboxId: juniorArtifactPreviews.sandboxId,
      slug: juniorArtifactPreviews.slug,
      updatedAt: juniorArtifactPreviews.updatedAt,
      upstreamUrl: juniorArtifactPreviews.upstreamUrl,
    })
    .from(juniorArtifactPreviews)
    .innerJoin(
      juniorThreads,
      eq(juniorThreads.threadId, juniorArtifactPreviews.threadId),
    )
    .where(
      and(
        eq(juniorArtifactPreviews.slug, slug),
        threadVisibleTo(juniorThreads, viewerUserId),
      ),
    );
  return row;
}

function sendableCloseCode(code: number): number {
  return code === 1000 || (code >= 3000 && code <= 4999) ? code : 1011;
}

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
  const early: unknown[] = [];
  return {
    async upgrade() {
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

export async function serveArtifactPreview(args: {
  app: PreviewApp;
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
      conversationUrl: getDashboardThreadLink(app, preview.threadId),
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
    return notRunning();
  }
  if (upstream.status === 502) {
    await upstream.body?.cancel();
    return notRunning();
  }
  const responseHeaders = new Headers(upstream.headers);
  for (const name of DROPPED_RESPONSE_HEADERS) responseHeaders.delete(name);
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
