import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { BaseContext } from "@/base-context";
import type { AuthenticatedRoute } from "@/operations/authenticated-route";
import { ARTIFACT_OPEN_PATH, artifactOpenPath } from "./open-path";
import { signInBlockedPage } from "./preview-page";
import {
  ARTIFACT_SESSION_CONTEXT,
  ARTIFACT_SESSION_COOKIE,
  artifactSessionSchema,
  parseArtifactHost,
  readSessionCookie,
  readSessionPayload,
} from "./session";

const CALLBACK_PATH = "/_sign-in/callback";
const CHECK_PATH = "/_sign-in/check";
const CODE_TTL_MS = 60 * 1000;

const codeSchema = artifactSessionSchema;

type SignInApp = Pick<BaseContext, "config" | "state">;

function codeKey(code: string): string {
  const hash = createHash("sha256").update(code).digest("hex");
  return `junior:artifacts:v1:code:${hash}`;
}

function sign(app: Pick<BaseContext, "config">, payload: string): string {
  const secret = app.config.secrets.juniorSecret;
  if (!secret) {
    throw new Error("Cannot sign artifact sessions without JUNIOR_SECRET");
  }
  return createHmac("sha256", secret)
    .update(`${ARTIFACT_SESSION_CONTEXT}:${payload}`)
    .digest("base64url");
}

function sessionToken(
  app: SignInApp,
  session: z.infer<typeof artifactSessionSchema>,
): string {
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
  return `${payload}.${sign(app, payload)}`;
}

export function readArtifactSession(
  app: Pick<BaseContext, "config">,
  request: Request,
  host: string,
): { userId: string } | undefined {
  const cookie = readSessionCookie(request);
  if (!cookie) return undefined;
  const expected = Buffer.from(sign(app, cookie.payload));
  const actual = Buffer.from(cookie.signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return undefined;
  }
  return readSessionPayload(cookie.payload, host);
}

function safeNext(value: string | null): string {
  return value?.startsWith("/") &&
    !value.startsWith("//") &&
    !value.includes("\\")
    ? value
    : "/";
}

function redirect(location: string, headers: Record<string, string> = {}) {
  return new Response(null, {
    status: 302,
    headers: {
      "cache-control": "no-store",
      location,
      "referrer-policy": "no-referrer",
      ...headers,
    },
  });
}

function openUrl(app: SignInApp, host: string, next: string): string {
  return new URL(
    artifactOpenPath(host, next),
    app.config.deployment.baseUrl,
  ).toString();
}

export function createArtifactOpenRoute(
  app: SignInApp,
  domain: string,
  sessionMaxAgeSeconds: number,
): AuthenticatedRoute {
  return {
    method: "GET",
    path: ARTIFACT_OPEN_PATH,
    async handler(request: Request, user: User) {
      const url = new URL(request.url);
      const host = url.searchParams.get("host")?.toLowerCase() ?? "";
      if (!parseArtifactHost(host, domain)) {
        return new Response("Not Found", { status: 404 });
      }
      const code = randomBytes(32).toString("base64url");
      await app.state.set(
        codeKey(code),
        {
          exp: Date.now() + sessionMaxAgeSeconds * 1000,
          host,
          userId: user.id,
        },
        CODE_TTL_MS,
      );
      const target = new URL(CALLBACK_PATH, `https://${host}`);
      target.searchParams.set("code", code);
      target.searchParams.set("next", safeNext(url.searchParams.get("next")));
      return redirect(target.toString());
    },
  };
}

export async function handleArtifactSignIn(
  app: SignInApp,
  request: Request,
): Promise<Response | undefined> {
  const url = new URL(request.url);
  const host = url.host.toLowerCase();
  if (url.pathname === CALLBACK_PATH && request.method === "GET") {
    const code = url.searchParams.get("code") ?? "";
    const next = safeNext(url.searchParams.get("next"));
    const stored = codeSchema.safeParse(await app.state.get(codeKey(code)));
    const claimed =
      stored.success &&
      stored.data.host === host &&
      (await app.state.setIfNotExists(
        `${codeKey(code)}:used`,
        true,
        CODE_TTL_MS,
      ));
    if (!claimed) return redirect(openUrl(app, host, next));
    const token = sessionToken(app, stored.data);
    const maxAge = Math.ceil((stored.data.exp - Date.now()) / 1000);
    return redirect(`${CHECK_PATH}?${new URLSearchParams({ next })}`, {
      "set-cookie": `${ARTIFACT_SESSION_COOKIE}=${token}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=None; Partitioned`,
    });
  }
  if (url.pathname === CHECK_PATH && request.method === "GET") {
    const next = safeNext(url.searchParams.get("next"));
    return readArtifactSession(app, request, host)
      ? redirect(next)
      : signInBlockedPage({
          dashboardOrigin: new URL(openUrl(app, host, next)).origin,
          href: new URL(next, `https://${host}`).toString(),
        });
  }
  if (!readArtifactSession(app, request, host)) {
    const mode = request.headers.get("sec-fetch-mode");
    return request.method === "GET" && (mode === null || mode === "navigate")
      ? redirect(openUrl(app, host, `${url.pathname}${url.search}`))
      : new Response("Unauthorized", {
          status: 401,
          headers: { "cache-control": "no-store" },
        });
  }
  return undefined;
}
