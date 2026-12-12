/**
 * Own the MCP OAuth paths and discovery documents.
 *
 * Every URL comes from the trusted public origin of the app. The documents
 * advertise Client ID Metadata Documents and no client registration endpoint.
 */
import { resolvePublicOrigin } from "@/api/public-origin";
import { API_SCOPE, MCP_SCOPES } from "./scopes";

export const MCP_PATH = "/api/mcp";
/** The REST API, the other resource that this server issues tokens for. */
export const API_PATH = "/api";
export const MCP_RESOURCE_METADATA_PATH =
  "/.well-known/oauth-protected-resource/api/mcp";
/**
 * RFC 9728 metadata of the REST API. A Junior serves it only when its REST
 * API has every route that its apps call, so an app reads it to choose
 * between the REST API and MCP.
 */
export const API_RESOURCE_METADATA_PATH =
  "/.well-known/oauth-protected-resource/api";
export const MCP_AUTHORIZATION_SERVER_METADATA_PATH =
  "/.well-known/oauth-authorization-server";
export const MCP_AUTHORIZE_PATH = "/api/mcp/oauth/authorize";
export const MCP_TOKEN_PATH = "/api/mcp/oauth/token";
/** Profile photos for MCP clients, which send the MCP bearer token. */
export const MCP_AVATAR_PATH_PREFIX = "/api/mcp/avatars/";
export const MCP_AVATAR_PATH = `${MCP_AVATAR_PATH_PREFIX}:identityId`;
/** Dashboard-authenticated consent page for one pending authorization. */
export const MCP_CONSENT_PATH = "/_junior/mcp/authorize/:authorizationId";

/** Absolute MCP and OAuth URLs for one public origin. */
export interface McpUrls {
  authorize: string;
  /** RFC 8414 issuer. It is the origin, without a trailing slash. */
  issuer: string;
  /** RFC 8707 resource indicator. Tokens are bound to this exact value. */
  resource: string;
  /** Resource indicator of the REST API. Only Junior's own apps get it. */
  apiResource: string;
  resourceMetadata: string;
  token: string;
  consent(authorizationId: string): string;
}

/** Resolve the MCP URLs for this request from the trusted public origin. */
export function resolveMcpUrls(request: Request, baseURL?: string): McpUrls {
  const origin = resolvePublicOrigin(request, baseURL);
  if (!origin) {
    throw new Error("MCP requires a configured public base URL");
  }
  const url = (path: string) => new URL(path, origin).toString();
  return {
    authorize: url(MCP_AUTHORIZE_PATH),
    issuer: origin.origin,
    resource: url(MCP_PATH),
    apiResource: url(API_PATH),
    resourceMetadata: url(MCP_RESOURCE_METADATA_PATH),
    token: url(MCP_TOKEN_PATH),
    consent: (authorizationId) =>
      url(
        MCP_CONSENT_PATH.replace(
          ":authorizationId",
          encodeURIComponent(authorizationId),
        ),
      ),
  };
}

/** RFC 9728 protected resource metadata for `/api/mcp`. */
export function protectedResourceMetadata(urls: McpUrls) {
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: [...MCP_SCOPES],
  };
}

/** RFC 9728 protected resource metadata for the REST API. */
export function apiProtectedResourceMetadata(urls: McpUrls) {
  return {
    resource: urls.apiResource,
    authorization_servers: [urls.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: [API_SCOPE],
  };
}

/** RFC 8414 authorization server metadata. CIMD is the only client model. */
export function authorizationServerMetadata(urls: McpUrls) {
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    scopes_supported: [...MCP_SCOPES],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  };
}
