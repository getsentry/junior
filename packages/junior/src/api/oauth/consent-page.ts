import { timingSafeEqual } from "node:crypto";
import type { User } from "@sentry/junior-plugin-api";
import { escapeHtml, renderHtmlPage, requestHasSameOrigin } from "@/html-page";
import {
  authorizationRedirect,
  authorizationResponseUrl,
  type AuthorizationResponse,
  bindMcpConsent,
  claimMcpAuthorization,
  readMcpAuthorization,
  type McpAuthorization,
} from "./authorization";
import { JUNIOR_IOS_CLIENT } from "./client-metadata";
import { issueAuthorizationCode } from "./grants";
import { resolveOAuthUrls, type OAuthServer } from "./metadata";
import { renderOAuthPage } from "./page";
import {
  MCP_SCOPE_DESCRIPTIONS,
  ONLY_SCOPE_DESCRIPTIONS,
  parseMcpScopes,
} from "./scopes";
import { sha256Hex, type OAuthState } from "./state";

function expiredPage(): Response {
  return renderOAuthPage({
    message: "Go back to the app and sign in again.",
    status: 410,
    title: "This sign-in request expired",
  });
}

function blockedPage(): Response {
  return renderOAuthPage({
    message: "Go back to the app and sign in again.",
    status: 403,
    title: "Request blocked",
  });
}

function isWebUrl(url: URL): boolean {
  return url.protocol === "https:" || url.protocol === "http:";
}

function formActionSource(redirectUri: string): string | undefined {
  const url = new URL(redirectUri);
  return isWebUrl(url) ? undefined : url.protocol;
}

function authorizationResponse(args: AuthorizationResponse): Response {
  const url = authorizationResponseUrl(args);
  if (!isWebUrl(url)) return authorizationRedirect(args);
  const href = escapeHtml(url.toString());
  return renderHtmlPage({
    bodyHtml: `    <p><a href="${href}">Continue to the app</a> if nothing happens.</p>`,
    headHtml: `  <meta http-equiv="refresh" content="0;url=${href}" />`,
    headers: {
      "content-security-policy":
        "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
      "referrer-policy": "no-referrer",
    },
    status: 200,
    title: "Redirecting…",
  });
}

function consentPage(args: {
  agentName: string;
  authorization: McpAuthorization;
  csrfToken: string;
}): Response {
  const clientHost = new URL(args.authorization.clientId).host;
  const isJuniorApp =
    args.authorization.clientId === JUNIOR_IOS_CLIENT.clientId;
  const clientName = isJuniorApp
    ? `${args.agentName} for iOS`
    : (args.authorization.clientName ?? clientHost);
  const { scope: granted } = args.authorization;
  const onlyDescription = ONLY_SCOPE_DESCRIPTIONS[granted];
  const scopes: [string, string][] = onlyDescription
    ? [[granted, onlyDescription]]
    : (parseMcpScopes(granted) ?? []).map((scope) => [
        scope,
        MCP_SCOPE_DESCRIPTIONS[scope],
      ]);
  const scopeItems = scopes
    .map(([scope, description]) =>
      isJuniorApp
        ? `<li>${escapeHtml(description)}</li>`
        : `<li>${escapeHtml(description)}<code>${escapeHtml(scope)}</code></li>`,
    )
    .join("");
  const publisher = isJuniorApp
    ? ""
    : `    <p>Published at <strong>${escapeHtml(clientHost)}</strong>.</p>\n`;
  return renderOAuthPage({
    bodyHtml: `${publisher}    <h2>${escapeHtml(clientName)} will be able to:</h2>
    <ul class="list">${scopeItems}</ul>
    <p class="warning" role="note">Only allow this if you started signing in from ${escapeHtml(clientName)}.</p>
    <form method="post" class="actions">
      <input type="hidden" name="csrf" value="${escapeHtml(args.csrfToken)}">
      <button type="submit" name="action" value="deny">Cancel</button>
      <button type="submit" name="action" value="approve" class="primary">Allow</button>
    </form>`,
    formActionSource: formActionSource(args.authorization.redirectUri),
    message: isJuniorApp
      ? `Sign in to use ${args.agentName} on your iPhone and iPad.`
      : `${clientName} wants to act as you in ${args.agentName}.`,
    status: 200,
    title: isJuniorApp
      ? `You’re connecting to ${clientName}`
      : `Connect ${clientName} to ${args.agentName}`,
  });
}

function csrfMatches(value: string, expectedHash: string): boolean {
  const actual = Buffer.from(sha256Hex(value), "hex");
  const expected = Buffer.from(expectedHash, "hex");
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

async function readForm(
  request: Request,
): Promise<{ action?: string | undefined; csrf?: string | undefined }> {
  try {
    const form = await request.formData();
    const action = form.get("action");
    const csrf = form.get("csrf");
    return {
      action: typeof action === "string" ? action : undefined,
      csrf: typeof csrf === "string" ? csrf : undefined,
    };
  } catch {
    return {};
  }
}

export async function handleOAuthConsentPage(args: {
  agentName: string;
  baseURL?: string | undefined;
  request: Request;
  server: OAuthServer;
  state: OAuthState;
  user: User;
}): Promise<Response> {
  const urls = resolveOAuthUrls(args.request, args.server, args.baseURL);
  const authorizationId =
    new URL(args.request.url).pathname.split("/").at(-1) ?? "";
  const pending = await readMcpAuthorization(args.state, authorizationId);
  if (!pending || pending.authorization.resource !== urls.resource) {
    return expiredPage();
  }
  const { authorization, consent } = pending;

  if (args.request.method === "GET") {
    const csrfToken = await bindMcpConsent({
      authorization,
      authorizationId,
      state: args.state,
      userId: args.user.id,
    });
    if (!csrfToken) return blockedPage();
    return consentPage({ agentName: args.agentName, authorization, csrfToken });
  }

  const form = await readForm(args.request);
  if (
    !requestHasSameOrigin(args.request) ||
    consent?.userId !== args.user.id ||
    !form.csrf ||
    !csrfMatches(form.csrf, consent.csrfHash) ||
    (form.action !== "approve" && form.action !== "deny")
  ) {
    return blockedPage();
  }
  if (!(await claimMcpAuthorization(args.state, authorizationId))) {
    return expiredPage();
  }

  const { issuer } = urls;
  if (form.action === "deny") {
    return authorizationResponse({
      issuer,
      params: {
        error: "access_denied",
        error_description: "The user denied access.",
      },
      redirectUri: authorization.redirectUri,
      state: authorization.state,
    });
  }
  const code = await issueAuthorizationCode({
    clientId: authorization.clientId,
    codeChallenge: authorization.codeChallenge,
    email: args.user.email,
    redirectUri: authorization.redirectUri,
    resource: authorization.resource,
    scope: authorization.scope,
    state: args.state,
  });
  return authorizationResponse({
    issuer,
    params: { code },
    redirectUri: authorization.redirectUri,
    state: authorization.state,
  });
}
