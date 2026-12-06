import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import {
  finishServiceAccountSignIn,
  startServiceAccountSignIn,
} from "@/chat/credentials/service-account";
import { logInfo } from "@/chat/logging";
import { escapeHtml } from "@/api/html";
import { htmlCallbackResponse } from "@/handlers/oauth-html";
import { jsonResponse } from "../http";
import { serveOperation, type OperationServices } from "../operation";
import type { JuniorApiEnv } from "../route";
import {
  serviceAccountParamsSchema,
  startServiceAccountSignInResponseSchema,
} from "../schema/service-account";
import { validateRequest } from "../validation";
import { requireAdmin } from "../viewer";
import { requirePlugin, serviceAccountOperations } from "./operations";

/**
 * Public URL of the OAuth callback for one plugin's service account.
 *
 * It uses the request origin unless a base URL is configured, so the
 * provider sends the Admin back to the dashboard session that started it.
 * The Vercel URL is not used here: it can name another host than the one
 * the Admin signed in on.
 */
function callbackUrl(
  app: Pick<AppContext, "config">,
  request: Request,
  provider: string,
): string {
  const base =
    app.config.deployment.configuredBaseUrl ?? new URL(request.url).origin;
  return new URL(
    `api/service-accounts/${encodeURIComponent(provider)}/callback`,
    base.endsWith("/") ? base : `${base}/`,
  ).toString();
}

function callbackPage(
  botName: string,
  title: string,
  message: string,
  status: number,
) {
  return htmlCallbackResponse(escapeHtml(title), escapeHtml(message), status, {
    botName,
    footerMessage: "You can close this tab and return to the dashboard.",
  });
}

/** Where the API mounts these routes. */
export const SERVICE_ACCOUNTS_API_PATH = "/api/service-accounts";

/**
 * Create admin-only routes for plugin service accounts. Sign-in reads the
 * request origin and answers with HTML, so it is not an operation. The
 * callback accepts only a sign-in that the same Admin started.
 */
export function createServiceAccountRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const botName = services.app.config.bot.userName;
  const app = new Hono<JuniorApiEnv>();

  app.post(
    "/:provider",
    requireAdmin,
    validateRequest("param", serviceAccountParamsSchema, "Invalid provider."),
    async (context) => {
      const { provider } = context.req.valid("param");
      const { authorizationUrl } = await startServiceAccountSignIn(
        services.app,
        {
          plugin: requirePlugin(services.app, provider),
          redirectUrl: callbackUrl(services.app, context.req.raw, provider),
          startedBy: context.get("viewer").email,
        },
      );
      return jsonResponse(startServiceAccountSignInResponseSchema, {
        authorizationUrl: authorizationUrl.toString(),
      });
    },
  );

  app.get(
    "/:provider/callback",
    requireAdmin,
    validateRequest("param", serviceAccountParamsSchema, "Invalid provider."),
    async (context) => {
      const { provider } = context.req.valid("param");
      const plugin = requirePlugin(services.app, provider);
      const viewer = context.get("viewer");
      const result = await finishServiceAccountSignIn(services.app, {
        callback: new URL(context.req.url).searchParams,
        connectedBy: viewer.email,
        plugin,
      });
      if (!result.ok) {
        return callbackPage(botName, "Connection failed", result.message, 400);
      }
      logInfo("dashboard.service_account.connected", {
        "app.credential.provider": provider,
      });
      return callbackPage(
        botName,
        `${plugin.manifest.displayName} service account connected`,
        `People who have not connected ${plugin.manifest.displayName} now use this account for what its policy allows.`,
        200,
      );
    },
  );

  for (const operation of serviceAccountOperations) {
    serveOperation(app, SERVICE_ACCOUNTS_API_PATH, operation, services);
  }
  return app;
}
