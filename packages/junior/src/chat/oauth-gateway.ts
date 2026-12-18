import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";

const GATEWAY_PATH = "/_junior/connect";
const CALLBACK_COOKIE_PATH = "/api/oauth/callback";
const CALLBACK_COOKIE_PREFIX = "junior_oauth_";
const LINK_KEY_PREFIX = "junior:oauth_gateway:v1:link:";
const BROWSER_KEY_PREFIX = "junior:oauth_gateway:v1:browser:";

export const OAUTH_GATEWAY_ROUTE = `${GATEWAY_PATH}/:linkId`;

const gatewayLinkSchema = z.object({
  authorizationUrl: z.string().min(1),
  credentialUserId: z.string().min(1),
  expiresAtMs: z.number().int(),
  state: z.string().min(1),
});

const browserBindingSchema = z.object({ tokenHash: z.string().min(1) });

type OAuthGatewayLink = z.infer<typeof gatewayLinkSchema>;

type OAuthGatewayBrowserClaim =
  | { status: "claimed"; setCookie: string }
  | { status: "reopened" }
  | { status: "opened_elsewhere" };

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}
function linkKey(linkId: string): string {
  return `${LINK_KEY_PREFIX}${sha256(linkId)}`;
}
function browserKey(state: string): string {
  return `${BROWSER_KEY_PREFIX}${sha256(state)}`;
}
function callbackCookieName(state: string): string {
  return `${CALLBACK_COOKIE_PREFIX}${sha256(state).slice(0, 24)}`;
}
function readCookie(request: Request, name: string): string | undefined {
  for (const part of request.headers.get("cookie")?.split(";") ?? []) {
    const separator = part.indexOf("=");
    if (separator > 0 && part.slice(0, separator).trim() === name) {
      return part.slice(separator + 1).trim();
    }
  }
  return undefined;
}
function remainingMs(link: OAuthGatewayLink): number {
  return link.expiresAtMs - Date.now();
}

export async function createOAuthGatewayLink(
  app: Pick<AppContext, "config" | "state">,
  input: {
    authorizationUrl: string;
    credentialUserId: string;
    expiresInMs: number;
    state: string;
  },
): Promise<string> {
  const baseUrl = app.config.deployment.baseUrl;
  if (!baseUrl) {
    throw new Error(
      "Cannot determine base URL (set JUNIOR_BASE_URL or deploy to Vercel)",
    );
  }
  const linkId = randomBytes(32).toString("base64url");
  await app.state.set(
    linkKey(linkId),
    {
      authorizationUrl: input.authorizationUrl,
      credentialUserId: input.credentialUserId,
      expiresAtMs: Date.now() + input.expiresInMs,
      state: input.state,
    } satisfies OAuthGatewayLink,
    input.expiresInMs,
  );
  return `${baseUrl}${GATEWAY_PATH}/${linkId}`;
}

export async function readOAuthGatewayLink(
  app: Pick<AppContext, "state">,
  linkId: string,
): Promise<OAuthGatewayLink | undefined> {
  const parsed = gatewayLinkSchema.safeParse(
    await app.state.get(linkKey(linkId)),
  );
  return parsed.success && remainingMs(parsed.data) > 0
    ? parsed.data
    : undefined;
}

export async function isOAuthCallbackFromGatewayBrowser(
  app: Pick<AppContext, "state">,
  request: Request,
  state: string,
): Promise<boolean> {
  const presented = readCookie(request, callbackCookieName(state));
  if (!presented) return false;
  const bound = browserBindingSchema.safeParse(
    await app.state.get(browserKey(state)),
  );
  if (!bound.success) return false;
  const expected = Buffer.from(bound.data.tokenHash);
  const actual = Buffer.from(sha256(presented));
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}

export async function claimOAuthGatewayBrowser(
  app: Pick<AppContext, "state">,
  request: Request,
  link: OAuthGatewayLink,
): Promise<OAuthGatewayBrowserClaim> {
  if (await isOAuthCallbackFromGatewayBrowser(app, request, link.state)) {
    return { status: "reopened" };
  }
  const ttlMs = remainingMs(link);
  const token = randomBytes(32).toString("base64url");
  const claimed = await app.state.setIfNotExists(
    browserKey(link.state),
    { tokenHash: sha256(token) } satisfies z.infer<typeof browserBindingSchema>,
    ttlMs,
  );
  if (!claimed) return { status: "opened_elsewhere" };
  const secure = new URL(request.url).protocol === "https:" ? "; Secure" : "";
  return {
    status: "claimed",
    setCookie: `${callbackCookieName(link.state)}=${token}; Path=${CALLBACK_COOKIE_PATH}; Max-Age=${Math.ceil(ttlMs / 1000)}; HttpOnly; SameSite=Lax${secure}`,
  };
}
