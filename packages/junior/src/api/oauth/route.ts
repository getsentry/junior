import { Hono } from "hono";
import type { AppContext } from "@/app/context-types";
import type { AuthenticatedRoute } from "@/operations/authenticated-route";
import { handleOAuthAuthorize } from "./authorization";
import { handleOAuthConsentPage } from "./consent-page";
import {
  enabledOAuthServers,
  OAUTH_SERVERS,
  OAUTH_ROUTE_PATHS,
  authorizationServerMetadata,
  protectedResourceMetadata,
  resolveOAuthUrls,
} from "./metadata";
import { handleOAuthToken, oauthTokenBodyLimit } from "./token";

export { OAUTH_ROUTE_PATHS };

type OAuthApp = Pick<AppContext, "config" | "state">;

function createOAuthHttpHandler(
  app: OAuthApp,
): (request: Request) => Response | Promise<Response> {
  const routes = new Hono();
  for (const server of enabledOAuthServers(app)) {
    const paths = OAUTH_SERVERS[server];
    const urls = (request: Request) =>
      resolveOAuthUrls(request, server, app.config.deployment.baseUrl);
    routes.get(paths.resourceMetadataPath, (c) =>
      Response.json(protectedResourceMetadata(urls(c.req.raw))),
    );
    routes.get(paths.metadataPath, (c) =>
      Response.json(authorizationServerMetadata(urls(c.req.raw))),
    );
    routes.get(paths.authorizePath, (c) =>
      handleOAuthAuthorize({
        app,
        request: c.req.raw,
        urls: urls(c.req.raw),
      }),
    );
    routes.post(paths.tokenPath, oauthTokenBodyLimit, (c) =>
      handleOAuthToken({
        request: c.req.raw,
        resource: urls(c.req.raw).resource,
        state: app.state,
      }),
    );
  }
  return routes.fetch;
}

export function mountOAuthRoutes(routes: Hono, app: OAuthApp): void {
  let handle: ReturnType<typeof createOAuthHttpHandler> | undefined;
  routes.on(["GET", "POST"], OAUTH_ROUTE_PATHS, (c) => {
    handle ??= createOAuthHttpHandler(app);
    return handle(c.req.raw);
  });
}

export function oauthConsentRoutes(app: OAuthApp): AuthenticatedRoute[] {
  return enabledOAuthServers(app).map((server) => ({
    handler: (request, user) =>
      handleOAuthConsentPage({
        agentName: app.config.bot.name,
        baseURL: app.config.deployment.baseUrl,
        request,
        server,
        state: app.state,
        user,
      }),
    method: ["GET", "POST"],
    path: OAUTH_SERVERS[server].consentPath,
  }));
}
