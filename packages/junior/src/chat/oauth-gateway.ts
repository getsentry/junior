import { randomBytes, timingSafeEqual } from "node:crypto";
import * as z from "zod";
import type { BaseContext } from "@/base-context";
import { encryptSecret } from "@/chat/encryption/secret";
import { createEncryptedState } from "@/chat/encryption/state";
import { OAUTH_GATEWAY_PATH } from "@/chat/oauth-gateway-path";

const LINK_KEY_PREFIX = "junior:oauth_gateway:v1:link:";
const BROWSER_KEY_PREFIX = "junior:oauth_gateway:v1:browser:";
const REFUSED_KEY_PREFIX = "junior:oauth_gateway:v1:refused:";

export const OAUTH_LINK_REUSE_WINDOW_MS = 10 * 60 * 1000;

export const OAUTH_GATEWAY_ROUTE = `${OAUTH_GATEWAY_PATH}/:link`;

const gatewayLinkSchema = z.object({
  authorizationUrl: z.string().min(1),
  credentialUserId: z.string().min(1),
  expiresAtMs: z.number().int(),
  id: z.string().min(1),
  provider: z.string().min(1),
  secret: z.string().min(1),
  state: z.string().min(1),
});

const gatewayBrowserSchema = z.object({
  cookieName: z.string().min(1),
  token: z.string().min(1),
});

export type OAuthLinkOwner = { credentialUserId: string; provider: string };

type OAuthGatewayLink = z.infer<typeof gatewayLinkSchema>;
type OAuthGatewayBrowser = z.infer<typeof gatewayBrowserSchema>;

type OAuthGatewayBrowserClaim =
  | { status: "claimed"; setCookie: string }
  | { status: "reopened" }
  | { status: "opened_elsewhere" };

function linkKey(id: string): string {
  return `${LINK_KEY_PREFIX}${id}`;
}

function browserKey(state: string): string {
  return `${BROWSER_KEY_PREFIX}${state}`;
}

function refusedKey({ credentialUserId, provider }: OAuthLinkOwner): string {
  return `${REFUSED_KEY_PREFIX}${provider}:${credentialUserId}`;
}

function isSameSecret(expected: string, actual: string): boolean {
  const expectedBytes = Buffer.from(expected);
  const actualBytes = Buffer.from(actual);
  return (
    expectedBytes.length === actualBytes.length &&
    timingSafeEqual(expectedBytes, actualBytes)
  );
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

function requireBaseUrl(app: Pick<BaseContext, "config">): string {
  const { baseUrl } = app.config.deployment;
  if (!baseUrl) {
    throw new Error(
      "Cannot determine base URL (set JUNIOR_BASE_URL or deploy to Vercel)",
    );
  }
  return baseUrl;
}

export async function createOAuthGatewayLink(
  app: Pick<BaseContext, "config" | "state">,
  input: OAuthLinkOwner & {
    authorizationUrl: string;
    expiresInMs: number;
    state: string;
  },
): Promise<string> {
  const baseUrl = requireBaseUrl(app);
  const id = randomBytes(16).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  await createEncryptedState(app, app.state).set(
    linkKey(id),
    {
      authorizationUrl: input.authorizationUrl,
      credentialUserId: input.credentialUserId,
      expiresAtMs: Date.now() + input.expiresInMs,
      id,
      provider: input.provider,
      secret,
      state: input.state,
    } satisfies OAuthGatewayLink,
    input.expiresInMs,
  );
  return `${baseUrl}${OAUTH_GATEWAY_PATH}/${id}.${secret}`;
}

export async function readOAuthGatewayLink(
  app: Pick<BaseContext, "config" | "state">,
  presented: string,
): Promise<OAuthGatewayLink | undefined> {
  const [id, secret, ...rest] = presented.split(".");
  if (!id || !secret || rest.length > 0) return undefined;
  const { data: link } = gatewayLinkSchema.safeParse(
    await createEncryptedState(app, app.state).get(linkKey(id)),
  );
  return link && isSameSecret(link.secret, secret) && remainingMs(link) > 0
    ? link
    : undefined;
}

export async function isOAuthCallbackFromGatewayBrowser(
  app: Pick<BaseContext, "config" | "state">,
  request: Request,
  state: string,
): Promise<boolean> {
  const { data: browser } = gatewayBrowserSchema.safeParse(
    await createEncryptedState(app, app.state).get(browserKey(state)),
  );
  const presented = browser && readCookie(request, browser.cookieName);
  return Boolean(presented && isSameSecret(browser.token, presented));
}

export async function recordOAuthBrowserRefused(
  app: Pick<BaseContext, "config" | "state">,
  owner: OAuthLinkOwner,
): Promise<void> {
  await createEncryptedState(app, app.state).set(
    refusedKey(owner),
    Date.now(),
    OAUTH_LINK_REUSE_WINDOW_MS,
  );
}

export async function wasOAuthBrowserRefusedSince(
  app: Pick<BaseContext, "config" | "state">,
  owner: OAuthLinkOwner,
  sinceMs: number,
): Promise<boolean> {
  const refusedAtMs = await createEncryptedState(app, app.state).get(
    refusedKey(owner),
  );
  return typeof refusedAtMs === "number" && refusedAtMs >= sinceMs;
}

export async function claimOAuthGatewayBrowser(
  app: Pick<BaseContext, "config" | "state">,
  request: Request,
  link: OAuthGatewayLink,
): Promise<OAuthGatewayBrowserClaim> {
  if (await isOAuthCallbackFromGatewayBrowser(app, request, link.state)) {
    return { status: "reopened" };
  }
  const secure = new URL(requireBaseUrl(app)).protocol === "https:";
  const browser: OAuthGatewayBrowser = {
    cookieName: `${secure ? "__Host-" : ""}junior_oauth_${link.id}`,
    token: randomBytes(32).toString("base64url"),
  };
  const ttlMs = remainingMs(link);
  const key = browserKey(link.state);
  const claimed = await app.state.setIfNotExists(
    key,
    encryptSecret(app, JSON.stringify(browser), key),
    ttlMs,
  );
  if (!claimed) return { status: "opened_elsewhere" };
  const cookie = [
    `${browser.cookieName}=${browser.token}`,
    "Path=/",
    `Max-Age=${Math.ceil(ttlMs / 1000)}`,
    "HttpOnly",
    "SameSite=Lax",
    ...(secure ? ["Secure"] : []),
  ];
  return { status: "claimed", setCookie: cookie.join("; ") };
}
