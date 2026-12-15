import { Hono } from "hono";
import type { AuthenticatedRoute } from "@/dashboard-routes";
import { handleOAuthAuthorize } from "./authorization";
import { handleOAuthConsentPage } from "./consent-page";
import {
  API_RESOURCE_METADATA_PATH,
  OAUTH_SERVER_NAMES,
  OAUTH_SERVERS,
  OAUTH_ROUTE_PATHS,
  apiProtectedResourceMetadata,
  authorizationServerMetadata,
  resolveOAuthUrls,
} from "./metadata";
import type { OAuthState } from "./state";
import { handleOAuthToken, oauthTokenBodyLimit } from "./token";

export { OAUTH_ROUTE_PATHS };

function createOAuthHttpHandler(options: {
  baseURL?: string | undefined;
  state: OAuthState;
}): (request: Request) => Response | Promise<Response> {
  const app = new Hono();
  app.get(API_RESOURCE_METADATA_PATH, (c) =>
    Response.json(
      apiProtectedResourceMetadata(
        resolveOAuthUrls(c.req.raw, "api", options.baseURL),
      ),
    ),
  );
  for (const server of OAUTH_SERVER_NAMES) {
    const paths = OAUTH_SERVERS[server];
    const urls = (request: Request) =>
      resolveOAuthUrls(request, server, options.baseURL);
    app.get(paths.metadataPath, (c) =>
      Response.json(authorizationServerMetadata(urls(c.req.raw))),
    );
    app.get(paths.authorizePath, (c) =>
      handleOAuthAuthorize({
        request: c.req.raw,
        state: options.state,
        urls: urls(c.req.raw),
      }),
    );
    app.post(paths.tokenPath, oauthTokenBodyLimit, (c) =>
      handleOAuthToken({
        request: c.req.raw,
        resource: urls(c.req.raw).resource,
        state: options.state,
      }),
    );
  }
  return app.fetch;
}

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

export function oauthConsentRoutes(options: {
  agentName: string;
  baseURL?: string | undefined;
  state: OAuthState;
}): AuthenticatedRoute[] {
  return OAUTH_SERVER_NAMES.map((server) => ({
    handler: (request, user) =>
      handleOAuthConsentPage({ ...options, request, server, user }),
    method: ["GET", "POST"],
    path: OAUTH_SERVERS[server].consentPath,
  }));
}
