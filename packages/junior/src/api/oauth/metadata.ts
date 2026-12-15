import { resolvePublicOrigin } from "@/api/public-origin";
import { MCP_PATH, MCP_RESOURCE_METADATA_PATH } from "@/api/mcp/paths";
import { API_SCOPE, MCP_SCOPES } from "./scopes";

export const API_PATH = "/api";

export const OAUTH_SERVER_NAMES = ["mcp", "api"] as const;

export type OAuthServer = (typeof OAUTH_SERVER_NAMES)[number];

export const OAUTH_SERVERS = {
  mcp: {
    issuerPath: "",
    metadataPath: "/.well-known/oauth-authorization-server",
    authorizePath: "/api/mcp/oauth/authorize",
    tokenPath: "/api/mcp/oauth/token",
    consentPath: "/_junior/mcp/authorize/:authorizationId",
    resourcePath: MCP_PATH,
    scopes: MCP_SCOPES,
  },
  api: {
    issuerPath: "/api/oauth",
    metadataPath: "/.well-known/oauth-authorization-server/api/oauth",
    authorizePath: "/api/oauth/authorize",
    tokenPath: "/api/oauth/token",
    consentPath: "/_junior/oauth/authorize/:authorizationId",
    resourcePath: API_PATH,
    scopes: [API_SCOPE],
  },
} as const satisfies Record<OAuthServer, unknown>;

export const API_RESOURCE_METADATA_PATH =
  "/.well-known/oauth-protected-resource/api";

export const OAUTH_ROUTE_PATHS = [
  API_RESOURCE_METADATA_PATH,
  ...Object.values(OAUTH_SERVERS).flatMap((server) => [
    server.metadataPath,
    server.authorizePath,
    server.tokenPath,
  ]),
];

export interface OAuthUrls {
  server: OAuthServer;
  authorize: string;
  issuer: string;
  resource: string;
  resourceMetadata: string;
  token: string;
  consent(authorizationId: string): string;
}

export function resolveOAuthUrls(
  request: Request,
  server: OAuthServer,
  baseURL?: string,
): OAuthUrls {
  const origin = resolvePublicOrigin(request, baseURL);
  if (!origin) {
    throw new Error("OAuth requires a configured public base URL");
  }
  const paths = OAUTH_SERVERS[server];
  const url = (path: string) => new URL(path, origin).toString();
  return {
    server,
    authorize: url(paths.authorizePath),
    issuer: origin.origin + paths.issuerPath,
    resource: url(paths.resourcePath),
    resourceMetadata: url(MCP_RESOURCE_METADATA_PATH),
    token: url(paths.tokenPath),
    consent: (authorizationId) =>
      url(
        paths.consentPath.replace(
          ":authorizationId",
          encodeURIComponent(authorizationId),
        ),
      ),
  };
}

export function protectedResourceMetadata(urls: OAuthUrls) {
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: [...MCP_SCOPES],
  };
}

export function apiProtectedResourceMetadata(urls: OAuthUrls) {
  return {
    resource: urls.resource,
    authorization_servers: [urls.issuer],
    bearer_methods_supported: ["header"],
    scopes_supported: [API_SCOPE],
  };
}

export function authorizationServerMetadata(urls: OAuthUrls) {
  return {
    issuer: urls.issuer,
    authorization_endpoint: urls.authorize,
    token_endpoint: urls.token,
    scopes_supported: [...OAUTH_SERVERS[urls.server].scopes],
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
    authorization_response_iss_parameter_supported: true,
    client_id_metadata_document_supported: true,
  };
}
