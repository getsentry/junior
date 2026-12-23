import { resolvePublicOrigin } from "@/api/public-origin";
import type { AppContext } from "@/app/context-types";
import { MCP_PATH } from "@/api/mcp/paths";
import { MCP_GATEWAY_PATH } from "@/mcp-gateway/path";
import { MCP_SCOPES } from "@/operations/mcp-scopes";
import { API_SCOPE, MCP_GATEWAY_SCOPE } from "./scopes";

export const API_PATH = "/api";

export const OAUTH_SERVER_NAMES = ["mcp", "api", "gateway"] as const;

export type OAuthServer = (typeof OAUTH_SERVER_NAMES)[number];

export const OAUTH_SERVERS = {
  mcp: {
    issuerPath: "",
    metadataPath: "/.well-known/oauth-authorization-server",
    authorizePath: "/api/mcp/oauth/authorize",
    tokenPath: "/api/mcp/oauth/token",
    consentPath: "/_junior/mcp/authorize/:authorizationId",
    resourcePath: MCP_PATH,
    resourceMetadataPath: "/.well-known/oauth-protected-resource/api/mcp",
    scopes: MCP_SCOPES,
  },
  api: {
    issuerPath: "/api/oauth",
    metadataPath: "/.well-known/oauth-authorization-server/api/oauth",
    authorizePath: "/api/oauth/authorize",
    tokenPath: "/api/oauth/token",
    consentPath: "/_junior/oauth/authorize/:authorizationId",
    resourcePath: API_PATH,
    resourceMetadataPath: "/.well-known/oauth-protected-resource/api",
    scopes: [API_SCOPE],
  },
  gateway: {
    issuerPath: "/api/mcp-gateway/oauth",
    metadataPath:
      "/.well-known/oauth-authorization-server/api/mcp-gateway/oauth",
    authorizePath: "/api/mcp-gateway/oauth/authorize",
    tokenPath: "/api/mcp-gateway/oauth/token",
    consentPath: "/_junior/mcp-gateway/authorize/:authorizationId",
    resourcePath: MCP_GATEWAY_PATH,
    resourceMetadataPath:
      "/.well-known/oauth-protected-resource/api/mcp-gateway",
    scopes: [MCP_GATEWAY_SCOPE],
  },
} as const satisfies Record<OAuthServer, unknown>;

export const OAUTH_ROUTE_PATHS = Object.values(OAUTH_SERVERS).flatMap(
  (server) => [
    server.resourceMetadataPath,
    server.metadataPath,
    server.authorizePath,
    server.tokenPath,
  ],
);

export function enabledOAuthServers(
  app: Pick<AppContext, "config">,
): OAuthServer[] {
  return OAUTH_SERVER_NAMES.filter(
    (server) => server !== "gateway" || app.config.mcpGateway,
  );
}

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
    resourceMetadata: url(paths.resourceMetadataPath),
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
    scopes_supported: [...OAUTH_SERVERS[urls.server].scopes],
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
