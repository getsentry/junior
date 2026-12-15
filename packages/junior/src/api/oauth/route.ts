/**
 * Own the HTTP edge of Junior's OAuth server: the authorization server
 * metadata, the REST API resource metadata, and the authorize and token
 * endpoints. MCP serves its own resource metadata at its own edge.
 */
import { Hono } from "hono";
import type { AuthenticatedRoute } from "@/dashboard-routes";
import { handleOAuthAuthorize } from "./authorization";
import { handleOAuthConsentPage } from "./consent-page";
import {
  API_RESOURCE_METADATA_PATH,
  LEGACY_OAUTH_TOKEN_PATH,
  OAUTH_AUTHORIZATION_SERVER_METADATA_PATH,
  OAUTH_AUTHORIZE_PATH,
  OAUTH_CONSENT_PATH,
  OAUTH_TOKEN_PATH,
  apiProtectedResourceMetadata,
  authorizationServerMetadata,
  resolveOAuthUrls,
} from "./metadata";
import type { OAuthState } from "./state";
import { handleOAuthToken, oauthTokenBodyLimit } from "./token";

/** Host paths that the app forwards to the OAuth handler. */
export const OAUTH_ROUTE_PATHS = [
  API_RESOURCE_METADATA_PATH,
  OAUTH_AUTHORIZATION_SERVER_METADATA_PATH,
  OAUTH_AUTHORIZE_PATH,
  OAUTH_TOKEN_PATH,
  LEGACY_OAUTH_TOKEN_PATH,
];

// The fetch handler for every path in `OAUTH_ROUTE_PATHS`.
function createOAuthHttpHandler(options: {
  /** Configured public origin. Unset allows only loopback request origins. */
  baseURL?: string | undefined;
  state: OAuthState;
}): (request: Request) => Response | Promise<Response> {
  const app = new Hono();
  const urls = (request: Request) => resolveOAuthUrls(request, options.baseURL);

  app.get(API_RESOURCE_METADATA_PATH, (c) =>
    Response.json(apiProtectedResourceMetadata(urls(c.req.raw))),
  );
  app.get(OAUTH_AUTHORIZATION_SERVER_METADATA_PATH, (c) =>
    Response.json(authorizationServerMetadata(urls(c.req.raw))),
  );
  app.get(OAUTH_AUTHORIZE_PATH, (c) =>
    handleOAuthAuthorize({
      request: c.req.raw,
      state: options.state,
      urls: urls(c.req.raw),
    }),
  );
  for (const path of [OAUTH_TOKEN_PATH, LEGACY_OAUTH_TOKEN_PATH]) {
    app.post(path, oauthTokenBodyLimit, (c) =>
      handleOAuthToken({ request: c.req.raw, state: options.state }),
    );
  }
  return app.fetch;
}

/** Mount the OAuth paths on the app, creating their handler on first use. */
export function mountOAuthRoutes(
  app: Hono,
  options: Parameters<typeof createOAuthHttpHandler>[0],
): void {
  let handle: ReturnType<typeof createOAuthHttpHandler> | undefined;
  app.on(["GET", "POST"], OAUTH_ROUTE_PATHS, (c) => {
    handle ??= createOAuthHttpHandler(options);
    return handle(c.req.raw);
  });
}

/** The dashboard route of the consent page, which needs a signed-in person. */
export function oauthConsentRoute(options: {
  agentName: string;
  baseURL?: string | undefined;
  state: OAuthState;
}): AuthenticatedRoute {
  return {
    handler: (request, user) =>
      handleOAuthConsentPage({ ...options, request, user }),
    method: ["GET", "POST"],
    path: OAUTH_CONSENT_PATH,
  };
}
