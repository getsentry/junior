/**
 * Sign-in for artifact hosts. Each artifact serves at `<slug>.<domain>`,
 * which the dashboard session cookie never reaches. The dashboard's open
 * route hands a signed-in person a single-use code for one host, and the
 * host's callback route trades it for a partitioned host-only session cookie.
 */
import {
  createHash,
  createHmac,
  randomBytes,
  timingSafeEqual,
} from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import type { AuthenticatedRoute } from "@/dashboard-routes";

/**
 * Dashboard route that sends a signed-in person to an artifact host. It is
 * outside `/api/`, so a signed-out browser goes to sign-in, not a JSON 401.
 */
export const ARTIFACT_OPEN_PATH = "/_junior/artifacts/open";
const CALLBACK_PATH = "/_sign-in/callback";
const COOKIE_NAME = "__Host-junior-artifact";
const CODE_TTL_MS = 60 * 1000;
const SESSION_CONTEXT = "junior-artifact-session";
const DEV_PREFIX = "dev--";
// Same rule as the `junior_artifacts` slug check.
const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;

const codeSchema = z.strictObject({
  exp: z.number(),
  host: z.string(),
  userId: z.string(),
});
const sessionSchema = z.strictObject({
  exp: z.number(),
  host: z.string(),
  userId: z.string(),
});

type SignInApp = Pick<AppContext, "config" | "state">;

/**
 * Return the artifact that a request host names, or nothing when the host is
 * not one label under the artifact domain. `dev--<slug>` is the artifact's
 * dev preview.
 */
export function parseArtifactHost(
  host: string | undefined,
  domain: string,
): { dev: boolean; slug: string } | undefined {
  const name = host?.toLowerCase().replace(/:\d+$/, "");
  const suffix = `.${domain}`;
  if (!name?.endsWith(suffix)) return undefined;
  const label = name.slice(0, -suffix.length);
  const dev = label.startsWith(DEV_PREFIX);
  const slug = dev ? label.slice(DEV_PREFIX.length) : label;
  return SLUG_RE.test(slug) && slug.length <= 58 ? { dev, slug } : undefined;
}

// State keeps a hash of each code, so a state dump holds no usable codes.
function codeKey(code: string): string {
  const hash = createHash("sha256").update(code).digest("hex");
  return `junior:artifacts:v1:code:${hash}`;
}

function sign(app: SignInApp, payload: string): string {
  const secret = app.config.secrets.juniorSecret;
  if (!secret) {
    throw new Error("Cannot sign artifact sessions without JUNIOR_SECRET");
  }
  return createHmac("sha256", secret)
    .update(`${SESSION_CONTEXT}:${payload}`)
    .digest("base64url");
}

function sessionToken(
  app: SignInApp,
  session: z.infer<typeof sessionSchema>,
): string {
  const payload = Buffer.from(JSON.stringify(session)).toString("base64url");
  return `${payload}.${sign(app, payload)}`;
}

/** Return the person whose session cookie the request sends for this host. */
export function readArtifactSession(
  app: SignInApp,
  request: Request,
  host: string,
): { userId: string } | undefined {
  const cookie = request.headers
    .get("cookie")
    ?.split(";")
    .map((part) => part.trim())
    .find((part) => part.startsWith(`${COOKIE_NAME}=`))
    ?.slice(COOKIE_NAME.length + 1);
  const [payload, signature, ...rest] = cookie?.split(".") ?? [];
  if (!payload || !signature || rest.length > 0) return undefined;
  const expected = Buffer.from(sign(app, payload));
  const actual = Buffer.from(signature);
  if (expected.length !== actual.length || !timingSafeEqual(expected, actual)) {
    return undefined;
  }
  let session: z.output<typeof sessionSchema>;
  try {
    session = sessionSchema.parse(
      JSON.parse(Buffer.from(payload, "base64url").toString("utf8")),
    );
  } catch {
    return undefined;
  }
  return session.host === host && session.exp > Date.now()
    ? { userId: session.userId }
    : undefined;
}

/** Return a same-origin path to send the browser to, or `/`. */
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
      // The callback URL carries the code, so no page may leak it.
      "referrer-policy": "no-referrer",
      ...headers,
    },
  });
}

/** Where an artifact host sends a browser that has no valid session. */
function openUrl(app: SignInApp, host: string, next: string): string {
  const url = new URL(ARTIFACT_OPEN_PATH, app.config.deployment.baseUrl);
  url.searchParams.set("host", host);
  url.searchParams.set("next", next);
  return url.toString();
}

/** The dashboard route that mints a code and redirects to the artifact host. */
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
        // Artifact sessions last as long as dashboard sessions.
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

/**
 * Answer the sign-in part of one request to an artifact host: the callback,
 * or a request without a valid session. Return undefined when the request
 * has a session, so the artifact serves.
 */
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
    // A used or expired code starts over, so a reload of the callback URL
    // still signs in.
    if (!claimed) return redirect(openUrl(app, host, next));
    const token = sessionToken(app, stored.data);
    const maxAge = Math.ceil((stored.data.exp - Date.now()) / 1000);
    return redirect(next, {
      "set-cookie": `${COOKIE_NAME}=${token}; Path=/; Max-Age=${maxAge}; Secure; HttpOnly; SameSite=None; Partitioned`,
    });
  }
  if (!readArtifactSession(app, request, host)) {
    // Page loads sign in. Asset and fetch requests cannot follow a sign-in
    // redirect, so they get a 401.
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
