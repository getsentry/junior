import type { Hono } from "hono";
import type { AppContext } from "@/app/context-types";
import type { AuthenticatedRoute } from "@/dashboard-routes";
import { handleClientSignInAuthorize } from "./authorize-page";
import {
  CLIENT_MCP_TOKEN_PATH,
  CLIENT_SIGN_IN_AUTHORIZE_PATH,
  CLIENT_SIGN_IN_TOKEN_PATH,
  CLIENT_SIGN_OUT_PATH,
  handleClientMcpToken,
  handleClientSignInToken,
  handleClientSignOut,
} from "./routes";

/** Routes that mount before the dashboard, which needs a session. */
export const CLIENT_SIGN_IN_PUBLIC_PATHS = [
  CLIENT_SIGN_IN_TOKEN_PATH,
  CLIENT_MCP_TOKEN_PATH,
  CLIENT_SIGN_OUT_PATH,
];

type ClientSignInApp = Pick<AppContext, "config" | "sql" | "state">;

/** The dashboard page where a signed-in user confirms an app sign-in. */
export function createClientSignInRoute(
  app: ClientSignInApp,
  agentName: string,
): AuthenticatedRoute {
  return {
    handler: (request, user) =>
      handleClientSignInAuthorize({
        agentName,
        request,
        state: app.state,
        user,
      }),
    method: ["GET", "POST"],
    path: CLIENT_SIGN_IN_AUTHORIZE_PATH,
  };
}

/** Mount the app session routes, which carry their own credentials. */
export function mountClientSignInRoutes(
  hono: Hono,
  app: ClientSignInApp,
): void {
  hono.post(CLIENT_SIGN_IN_TOKEN_PATH, (c) =>
    handleClientSignInToken({ app, request: c.req.raw, state: app.state }),
  );
  hono.post(CLIENT_MCP_TOKEN_PATH, (c) =>
    handleClientMcpToken({
      app,
      baseURL: app.config.deployment.baseUrl,
      request: c.req.raw,
      state: app.state,
    }),
  );
  hono.post(CLIENT_SIGN_OUT_PATH, (c) => handleClientSignOut(app, c.req.raw));
}
