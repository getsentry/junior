/**
 * Own Junior's OAuth server paths and discovery documents. The server issues
 * tokens for two resources: MCP at `/api/mcp`, and the REST API for Junior's
 * own apps.
 *
 * Every URL comes from the trusted public origin of the app. The documents
 * advertise Client ID Metadata Documents and no client registration endpoint.
 */
import { resolvePublicOrigin } from "@/api/public-origin";
import { MCP_PATH, MCP_RESOURCE_METADATA_PATH } from "@/api/mcp/paths";
import { API_SCOPE, MCP_SCOPES } from "./scopes";

/** The REST API, the other resource that this server issues tokens for. */
export const API_PATH = "/api";
/**
 * RFC 9728 metadata of the REST API. A Junior serves it only when its REST
 * API has every route that its apps call, so an app reads it to choose
 * between the REST API and MCP.
 */
export const API_RESOURCE_METADATA_PATH =
  "/.well-known/oauth-protected-resource/api";
export const OAUTH_AUTHORIZATION_SERVER_METADATA_PATH =
  "/.well-known/oauth-authorization-server";
export const OAUTH_AUTHORIZE_PATH = "/api/oauth/authorize";
export const OAUTH_TOKEN_PATH = "/api/oauth/token";
/**
 * The token path before the OAuth server moved out of MCP. Released iOS
 * builds refresh tokens here without reading the metadata.
 */
export const LEGACY_OAUTH_TOKEN_PATH = "/api/mcp/oauth/token";
/** Dashboard-authenticated consent page for one pending authorization. */
export const OAUTH_CONSENT_PATH = "/_junior/oauth/authorize/:authorizationId";

/** Absolute OAuth and resource URLs for one public origin. */
export interface OAuthUrls {
  authorize: string;
  /** RFC 8414 issuer. It is the origin, without a trailing slash. */
  issuer: string;
  /** RFC 8707 resource indicator of MCP. Tokens are bound to this value. */
  resource: string;
  /** Resource indicator of the REST API. Only Junior's own apps get it. */
  apiResource: string;
  resourceMetadata: string;
  token: string;
  consent(authorizationId: string): string;
}

/** Resolve the OAuth URLs for this request from the trusted public origin. */
export function resolveOAuthUrls(
  request: Request,
  baseURL?: string,
): OAuthUrls {
  const origin = resolvePublicOrigin(request, baseURL);
  if (!origin) {
    throw new Error("OAuth requires a configured public base URL");
  }
  const url = (path: string) => new URL(path, origin).toString();
  return {
    authorize: url(OAUTH_AUTHORIZE_PATH),
    issuer: origin.origin,
    resource: url(MCP_PATH),
    apiResource: url(API_PATH),
    resourceMetadata: url(MCP_RESOURCE_METADATA_PATH),
    token: url(OAUTH_TOKEN_PATH),
    consent: (authorizationId) =>
      url(
        OAUTH_CONSENT_PATH.replace(
          ":authorizationId",
          encodeURIComponent(authorizationId),
        ),
      ),
  };
}

/** RFC 9728 protected resource metadata for `/api/mcp`. */
export function protectedResourceMetadata(urls: OAuthUrls) {
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: [...MCP_SCOPES],
  };
}

/** RFC 9728 protected resource metadata for the REST API. */
export function apiProtectedResourceMetadata(urls: OAuthUrls) {
  return {
    resource: urls.apiResource,
    authorization_servers: [urls.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: [API_SCOPE],
  };
}

/** RFC 8414 authorization server metadata. CIMD is the only client model. */
export function authorizationServerMetadata(urls: OAuthUrls) {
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
