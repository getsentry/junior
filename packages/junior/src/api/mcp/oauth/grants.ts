/**
 * Own MCP OAuth grants: authorization codes, access tokens, and refresh
 * tokens. Every secret is random, opaque, and stored only as a SHA-256 hash
 * in shared state with a TTL. A grant ends `GRANT_MAX_AGE_MS` after consent,
 * and refresh does not extend it. A grant that an app session minted also
 * ends when that session ends or is revoked.
 */
import type { AppContext } from "@/app/context-types";
import { randomBytes, randomUUID } from "node:crypto";
import * as z from "zod";
import { pkceVerifierMatches } from "@/api/pkce";
import { logWarn } from "@/chat/logging";
import { signInSessionIsActive } from "@/chat/sign-in/sessions";
import {
  MCP_ALL_SCOPES,
  mcpScopeValueSchema,
  parseMcpScopes,
  type McpScope,
} from "./scopes";
import { mcpStateKey, readRecord, sha256Hex, type McpState } from "./state";

const CODE_TTL_MS = 60 * 1000;
const ACCESS_TOKEN_TTL_MS = 60 * 60 * 1000;
const GRANT_MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;
const REFRESH_REUSE_GRACE_MS = 60 * 1000;
// Prefixes let secret scanners find leaked tokens. They carry no authority.
const ACCESS_TOKEN_PREFIX = "jr_mcp_at_";
const REFRESH_TOKEN_PREFIX = "jr_mcp_rt_";

const authorizationCodeSchema = z
  .object({
    clientId: z.string().min(1),
    codeChallenge: z.string().min(1),
    /** Verified email of the user who approved consent. */
    email: z.string().min(1),
    /** Grant that this code creates. Reuse of the code revokes it. */
    grantId: z.string().uuid(),
    redirectUri: z.string().min(1),
    resource: z.string().min(1),
    scope: mcpScopeValueSchema,
  })
  .strict();

const grantSchema = z
  .object({
    clientId: z.string().min(1),
    email: z.string().min(1),
    /** Absolute end of the grant. Refresh never moves it. */
    expiresAtMs: z.number().int().positive(),
    resource: z.string().min(1),
    scope: mcpScopeValueSchema,
    /** App session that minted the grant. It works only while that does. */
    sessionId: z.string().uuid().optional(),
  })
  .strict();

// An access or refresh token record. Its state TTL ends the token.
const tokenSchema = z.object({ grantId: z.string().uuid() }).strict();

type AuthorizationCode = z.output<typeof authorizationCodeSchema>;
type Grant = z.output<typeof grantSchema>;

type McpTokens = {
  access_token: string;
  expires_in: number;
  refresh_token: string;
  scope: string;
  token_type: "Bearer";
};

/** Result of one token request, with a standard OAuth error code on failure. */
export type McpTokenResult =
  | { ok: true; tokens: McpTokens }
  | {
      description: string;
      error: "invalid_grant" | "invalid_scope";
      ok: false;
    };

function codeKey(code: string): string {
  return mcpStateKey("code", sha256Hex(code));
}

function grantKey(grantId: string): string {
  return mcpStateKey("grant", grantId);
}

function revokedGrantKey(grantId: string): string {
  return `${grantKey(grantId)}:revoked`;
}

function accessTokenKey(token: string): string {
  return mcpStateKey("access", sha256Hex(token));
}

function refreshTokenKey(token: string): string {
  return mcpStateKey("refresh", sha256Hex(token));
}

function invalidGrant(description: string): McpTokenResult {
  return { description, error: "invalid_grant", ok: false };
}

/** Issue a single-use authorization code for one approved consent. */
export async function issueAuthorizationCode(args: {
  clientId: string;
  codeChallenge: string;
  email: string;
  redirectUri: string;
  resource: string;
  /** Approved scopes as a stored scope value. */
  scope: string;
  state: McpState;
}): Promise<string> {
  const code = randomBytes(32).toString("base64url");
  const record: AuthorizationCode = {
    clientId: args.clientId,
    codeChallenge: args.codeChallenge,
    email: args.email,
    grantId: randomUUID(),
    redirectUri: args.redirectUri,
    resource: args.resource,
    scope: args.scope,
  };
  await args.state.set(codeKey(code), record, CODE_TTL_MS);
  return code;
}

/**
 * Revoke a grant after a reused code or refresh token. The marker lives for
 * `GRANT_MAX_AGE_MS`, and no grant or token lives longer, so a racing request
 * that saves the grant again cannot bring it back.
 */
async function revokeGrant(args: {
  clientId: string;
  grantId: string;
  reason: "authorization_code_reused" | "refresh_token_reused";
  state: McpState;
}): Promise<void> {
  await args.state.set(revokedGrantKey(args.grantId), true, GRANT_MAX_AGE_MS);
  await args.state.delete(grantKey(args.grantId));
  logWarn("mcp.oauth.grant.revoked", {
    "app.mcp.client_id": args.clientId,
    "app.mcp.revoke_reason": args.reason,
  });
}

/** Read a grant that is not revoked and has not ended. */
async function readGrant(
  app: Pick<AppContext, "sql">,
  state: McpState,
  grantId: string,
): Promise<Grant | undefined> {
  if ((await state.get(revokedGrantKey(grantId))) !== null) return undefined;
  const grant = await readRecord(state, grantKey(grantId), grantSchema);
  if (!grant || grant.expiresAtMs <= Date.now()) return undefined;
  if (grant.sessionId && !(await signInSessionIsActive(app, grant.sessionId))) {
    return undefined;
  }
  return grant;
}

/**
 * Save a grant and issue a new access and refresh token pair for it. No
 * record outlives the grant.
 */
async function issueTokens(
  state: McpState,
  grantId: string,
  grant: Grant,
): Promise<McpTokenResult> {
  const grantTtlMs = grant.expiresAtMs - Date.now();
  if (grantTtlMs <= 0) return invalidGrant("The grant has expired.");
  const accessTtlMs = Math.min(ACCESS_TOKEN_TTL_MS, grantTtlMs);
  const accessToken = `${ACCESS_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  const refreshToken = `${REFRESH_TOKEN_PREFIX}${randomBytes(32).toString("base64url")}`;
  await state.set(grantKey(grantId), grant, grantTtlMs);
  await state.set(accessTokenKey(accessToken), { grantId }, accessTtlMs);
  await state.set(refreshTokenKey(refreshToken), { grantId }, grantTtlMs);
  return {
    ok: true,
    tokens: {
      access_token: accessToken,
      expires_in: Math.floor(accessTtlMs / 1000),
      refresh_token: refreshToken,
      scope: grant.scope,
      token_type: "Bearer",
    },
  };
}

/**
 * Exchange one authorization code for tokens. The code stays stored until it
 * expires. A second valid use of the code revokes the grant that the first
 * use created (RFC 6749 section 4.1.2).
 */
export async function exchangeAuthorizationCode(args: {
  clientId: string;
  code: string;
  codeVerifier: string;
  redirectUri: string;
  resource?: string | undefined;
  state: McpState;
}): Promise<McpTokenResult> {
  const key = codeKey(args.code);
  const code = await readRecord(args.state, key, authorizationCodeSchema);
  if (
    !code ||
    code.clientId !== args.clientId ||
    code.redirectUri !== args.redirectUri ||
    (args.resource !== undefined && args.resource !== code.resource) ||
    !pkceVerifierMatches(args.codeVerifier, code.codeChallenge)
  ) {
    return invalidGrant("The authorization code is not valid.");
  }
  if (!(await args.state.setIfNotExists(`${key}:used`, true, CODE_TTL_MS))) {
    await revokeGrant({
      clientId: code.clientId,
      grantId: code.grantId,
      reason: "authorization_code_reused",
      state: args.state,
    });
    return invalidGrant("The authorization code was already used.");
  }
  return await issueTokens(args.state, code.grantId, {
    clientId: code.clientId,
    email: code.email,
    expiresAtMs: Date.now() + GRANT_MAX_AGE_MS,
    resource: code.resource,
    scope: code.scope,
  });
}

/**
 * Issue a grant with every MCP scope to the app client of one sign-in
 * session. The grant ends no later than the session, and it stops working
 * when the session is revoked.
 */
export async function issueSessionGrant(args: {
  clientId: string;
  email: string;
  resource: string;
  sessionExpiresAt: Date;
  sessionId: string;
  state: McpState;
}): Promise<McpTokenResult> {
  return await issueTokens(args.state, randomUUID(), {
    clientId: args.clientId,
    email: args.email,
    expiresAtMs: Math.min(
      Date.now() + GRANT_MAX_AGE_MS,
      args.sessionExpiresAt.getTime(),
    ),
    resource: args.resource,
    scope: MCP_ALL_SCOPES,
    sessionId: args.sessionId,
  });
}

/**
 * Rotate a refresh token. Each refresh token works once. A second use of a
 * rotated token within `REFRESH_REUSE_GRACE_MS` fails. A later second use
 * revokes the whole grant, so a stolen token stops working for both the
 * thief and the client.
 */
export async function refreshGrant(args: {
  app: Pick<AppContext, "sql">;
  clientId: string;
  refreshToken: string;
  resource?: string | undefined;
  scope?: string | undefined;
  state: McpState;
}): Promise<McpTokenResult> {
  if (!args.refreshToken.startsWith(REFRESH_TOKEN_PREFIX)) {
    return invalidGrant("The refresh token is not valid.");
  }
  const key = refreshTokenKey(args.refreshToken);
  const token = await readRecord(args.state, key, tokenSchema);
  const grant = token
    ? await readGrant(args.app, args.state, token.grantId)
    : undefined;
  if (
    !token ||
    !grant ||
    grant.clientId !== args.clientId ||
    (args.resource !== undefined && args.resource !== grant.resource)
  ) {
    return invalidGrant("The refresh token is not valid.");
  }
  // Refresh cannot narrow or widen a grant. Connect again for other scopes.
  if (
    args.scope !== undefined &&
    parseMcpScopes(args.scope)?.join(" ") !==
      parseMcpScopes(grant.scope)?.join(" ")
  ) {
    return {
      description: `Refresh keeps the granted scope: ${grant.scope}.`,
      error: "invalid_scope",
      ok: false,
    };
  }
  const usedKey = `${key}:used`;
  if (
    !(await args.state.setIfNotExists(
      usedKey,
      Date.now(),
      grant.expiresAtMs - Date.now(),
    ))
  ) {
    const usedAtMs = await readRecord(args.state, usedKey, z.number());
    if (
      usedAtMs !== undefined &&
      Date.now() - usedAtMs < REFRESH_REUSE_GRACE_MS
    ) {
      return invalidGrant("The refresh token was already rotated.");
    }
    await revokeGrant({
      clientId: grant.clientId,
      grantId: token.grantId,
      reason: "refresh_token_reused",
      state: args.state,
    });
    return invalidGrant("The refresh token was already used.");
  }
  return await issueTokens(args.state, token.grantId, grant);
}

/** The user and scopes of one valid MCP access token. */
export type McpAccessGrant = { email: string; scopes: McpScope[] };

/**
 * Return the user email and scopes of one MCP access token for one
 * resource. Personal tokens and other bearer values never match, because
 * only this module stores MCP access tokens.
 */
export async function authenticateMcpAccessToken(args: {
  app: Pick<AppContext, "sql">;
  resource: string;
  state: McpState;
  token: string;
}): Promise<McpAccessGrant | undefined> {
  if (!args.token.startsWith(ACCESS_TOKEN_PREFIX)) return undefined;
  const token = await readRecord(
    args.state,
    accessTokenKey(args.token),
    tokenSchema,
  );
  if (!token) return undefined;
  const grant = await readGrant(args.app, args.state, token.grantId);
  if (!grant || grant.resource !== args.resource) return undefined;
  // The stored value is already validated, so it always parses.
  return { email: grant.email, scopes: parseMcpScopes(grant.scope) ?? [] };
}
