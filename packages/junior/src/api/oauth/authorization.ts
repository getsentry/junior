import { randomBytes } from "node:crypto";
import * as z from "zod";
import type { AppContext } from "@/app/context-types";
import { gatewayAgentName } from "@/mcp-gateway/agents";
import {
  JUNIOR_IOS_CLIENT,
  redirectUriMatches,
  resolveMcpClient,
} from "./client-metadata";
import { OAUTH_SERVERS, type OAuthUrls } from "./metadata";
import { renderOAuthPage } from "./page";
import {
  grantScopeValueSchema,
  MCP_ALL_SCOPES,
  parseMcpScopes,
} from "./scopes";
import { oauthStateKey, readRecord, sha256Hex, type OAuthState } from "./state";

const AUTHORIZATION_TTL_MS = 10 * 60 * 1000;
const STATE_MAX_LENGTH = 1_000;
const AUTHORIZATION_ID_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;

const mcpAuthorizationSchema = z
  .object({
    clientId: z.string().min(1),
    clientName: z.string().min(1).optional(),
    codeChallenge: z.string().regex(CODE_CHALLENGE_PATTERN),
    expiresAtMs: z.number().int().positive(),
    redirectUri: z.string().min(1),
    resource: z.string().min(1),
    scope: grantScopeValueSchema,
    state: z.string().max(STATE_MAX_LENGTH).optional(),
  })
  .strict();

export type McpAuthorization = z.output<typeof mcpAuthorizationSchema>;

const mcpConsentSchema = z
  .object({
    csrfHash: z.string().length(64),
    userId: z.string().min(1),
  })
  .strict();

type McpConsent = z.output<typeof mcpConsentSchema>;

function authorizationKey(authorizationId: string): string {
  return oauthStateKey("authorization", authorizationId);
}

function consentKey(authorizationId: string): string {
  return `${authorizationKey(authorizationId)}:consent`;
}

function claimedKey(authorizationId: string): string {
  return `${authorizationKey(authorizationId)}:claimed`;
}

export async function readMcpAuthorization(
  state: OAuthState,
  authorizationId: string,
): Promise<
  | { authorization: McpAuthorization; consent?: McpConsent | undefined }
  | undefined
> {
  if (!AUTHORIZATION_ID_PATTERN.test(authorizationId)) return undefined;
  const authorization = await readRecord(
    state,
    authorizationKey(authorizationId),
    mcpAuthorizationSchema,
  );
  if (!authorization || authorization.expiresAtMs <= Date.now()) {
    return undefined;
  }
  if ((await state.get(claimedKey(authorizationId))) !== null) return undefined;
  const consent = await readRecord(
    state,
    consentKey(authorizationId),
    mcpConsentSchema,
  );
  return { authorization, consent };
}

export async function bindMcpConsent(args: {
  authorization: McpAuthorization;
  authorizationId: string;
  state: OAuthState;
  userId: string;
}): Promise<string | undefined> {
  const ttlMs = args.authorization.expiresAtMs - Date.now();
  if (ttlMs <= 0) return undefined;
  const csrfToken = randomBytes(32).toString("base64url");
  const consent: McpConsent = {
    csrfHash: sha256Hex(csrfToken),
    userId: args.userId,
  };
  const key = consentKey(args.authorizationId);
  if (await args.state.setIfNotExists(key, consent, ttlMs)) return csrfToken;
  const owner = await readRecord(args.state, key, mcpConsentSchema);
  if (owner?.userId !== args.userId) return undefined;
  await args.state.set(key, consent, ttlMs);
  return csrfToken;
}

export async function claimMcpAuthorization(
  state: OAuthState,
  authorizationId: string,
): Promise<boolean> {
  const claimed = await state.setIfNotExists(
    claimedKey(authorizationId),
    true,
    AUTHORIZATION_TTL_MS,
  );
  if (claimed) {
    await state.delete(authorizationKey(authorizationId));
    await state.delete(consentKey(authorizationId));
  }
  return claimed;
}

export type AuthorizationResponse = {
  issuer: string;
  params: Record<string, string>;
  redirectUri: string;
  state?: string | undefined;
};

export function authorizationResponseUrl(args: AuthorizationResponse): URL {
  const url = new URL(args.redirectUri);
  for (const [name, value] of Object.entries(args.params)) {
    url.searchParams.set(name, value);
  }
  if (args.state !== undefined) url.searchParams.set("state", args.state);
  url.searchParams.set("iss", args.issuer);
  return url;
}

export function authorizationRedirect(args: AuthorizationResponse): Response {
  return new Response(null, {
    status: 303,
    headers: {
      "cache-control": "no-store",
      location: authorizationResponseUrl(args).toString(),
    },
  });
}

function invalidClientPage(message: string): Response {
  return renderOAuthPage({
    message,
    status: 400,
    title: "This app cannot connect",
  });
}

export async function handleOAuthAuthorize(args: {
  app: Pick<AppContext, "config" | "state">;
  request: Request;
  urls: OAuthUrls;
}): Promise<Response> {
  const { app, urls } = args;
  const params = new URL(args.request.url).searchParams;
  const clientId = params.get("client_id") ?? "";
  const redirectUri = params.get("redirect_uri") ?? "";
  if (urls.server === "gateway" && !gatewayAgentName(app, clientId)) {
    return invalidClientPage(
      `This app is not on the list of allowed agents. Its client ID is "${clientId}".`,
    );
  }
  const client = await resolveMcpClient(app.state, clientId);
  if (!client) {
    return invalidClientPage(
      "The client ID is not a valid client metadata document URL.",
    );
  }
  if (!redirectUriMatches(client, redirectUri)) {
    return invalidClientPage(
      "The redirect URI is not registered by this client.",
    );
  }

  const oauthState = params.get("state") ?? undefined;
  const fail = (error: string, description: string) =>
    authorizationRedirect({
      issuer: urls.issuer,
      params: { error, error_description: description },
      redirectUri,
      state: oauthState,
    });
  if (params.get("response_type") !== "code") {
    return fail("unsupported_response_type", "Use response_type=code.");
  }
  const codeChallenge = params.get("code_challenge") ?? "";
  if (
    params.get("code_challenge_method") !== "S256" ||
    !CODE_CHALLENGE_PATTERN.test(codeChallenge)
  ) {
    return fail("invalid_request", "PKCE with S256 is required.");
  }
  if (oauthState !== undefined && oauthState.length > STATE_MAX_LENGTH) {
    return fail("invalid_request", "The state parameter is too long.");
  }
  const resource = params.get("resource");
  const requestedScope = params.get("scope")?.trim();
  if (resource !== urls.resource) {
    return fail("invalid_target", `The resource must be ${urls.resource}.`);
  }
  if (urls.server === "api" && client.clientId !== JUNIOR_IOS_CLIENT.clientId) {
    return fail("unauthorized_client", "Only the iOS app can use this API.");
  }
  let scope: string;
  if (urls.server === "mcp") {
    const scopes = parseMcpScopes(requestedScope || MCP_ALL_SCOPES);
    if (!scopes) {
      return fail("invalid_scope", `Use only these scopes: ${MCP_ALL_SCOPES}.`);
    }
    scope = scopes.join(" ");
  } else {
    [scope] = OAUTH_SERVERS[urls.server].scopes;
    if (requestedScope && requestedScope !== scope) {
      return fail("invalid_scope", `Use the scope ${scope}.`);
    }
  }

  const authorizationId = randomBytes(32).toString("base64url");
  const authorization: McpAuthorization = {
    clientId: client.clientId,
    clientName: client.name,
    codeChallenge,
    expiresAtMs: Date.now() + AUTHORIZATION_TTL_MS,
    redirectUri,
    resource,
    scope,
    state: oauthState,
  };
  await app.state.set(
    authorizationKey(authorizationId),
    authorization,
    AUTHORIZATION_TTL_MS,
  );
  return new Response(null, {
    status: 302,
    headers: {
      "cache-control": "no-store",
      location: urls.consent(authorizationId),
    },
  });
}
