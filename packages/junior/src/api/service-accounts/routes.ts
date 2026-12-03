import type { AppContext } from "@/app/context-types";
import { mapBounded } from "@/chat/fan-out";
import { Hono } from "hono";
import {
  disconnectServiceAccount,
  finishServiceAccountSignIn,
  getServiceAccountStatus,
  serviceAccountPlugins,
  startServiceAccountSignIn,
} from "@/chat/credentials/service-account";
import { logInfo } from "@/chat/logging";
import type { PluginDefinition } from "@/chat/plugins/types";
import { escapeHtml } from "@/api/html";
import { htmlCallbackResponse } from "@/handlers/oauth-html";
import { jsonResponse, throwApiError } from "../http";
import type { JuniorApiEnv } from "../route";
import {
  disconnectServiceAccountResponseSchema,
  serviceAccountListSchema,
  serviceAccountParamsSchema,
  startServiceAccountSignInResponseSchema,
} from "../schema/service-account";
import { validateRequest } from "../validation";
import { requireAdmin } from "../viewer";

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

function requirePlugin(
  app: Pick<AppContext, "catalog">,
  provider: string,
): PluginDefinition {
  const plugin = app.catalog.getDefinition(provider);
  if (!plugin?.manifest.accounts?.serviceAccount) {
    throwApiError(404, "Service account not found.");
  }
  return plugin;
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

/**
 * Create admin-only routes that list, connect, and disconnect plugin service
 * accounts.
 *
 * Whoever signs in decides which account everyone falls back to, so every
 * route, including the OAuth callback, requires a Junior admin. The callback
 * also accepts only a sign-in that the same Admin started.
 */
export function createServiceAccountRoutes(options: {
  app: Pick<AppContext, "catalog" | "config" | "state">;
  botName: string;
}): Hono<JuniorApiEnv> {
  const { botName } = options;
  const app = new Hono<JuniorApiEnv>();

  app.get("/", requireAdmin, async () =>
    jsonResponse(serviceAccountListSchema, {
      serviceAccounts: await mapBounded(
        serviceAccountPlugins(options.app.catalog.getProviders()),
        (plugin) => getServiceAccountStatus(options.app, plugin),
      ),
    }),
  );

  app.post(
    "/:provider",
    requireAdmin,
    validateRequest("param", serviceAccountParamsSchema, "Invalid provider."),
    async (context) => {
      const { provider } = context.req.valid("param");
      const { authorizationUrl } = await startServiceAccountSignIn(
        options.app,
        {
          plugin: requirePlugin(options.app, provider),
          redirectUrl: callbackUrl(options.app, context.req.raw, provider),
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
      const plugin = requirePlugin(options.app, provider);
      const viewer = context.get("viewer");
      const result = await finishServiceAccountSignIn(options.app, {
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

  app.delete(
    "/:provider",
    requireAdmin,
    validateRequest("param", serviceAccountParamsSchema, "Invalid provider."),
    async (context) => {
      const { provider } = context.req.valid("param");
      await disconnectServiceAccount(
        options.app,
        requirePlugin(options.app, provider),
      );
      logInfo("dashboard.service_account.disconnected", {
        "app.credential.provider": provider,
      });
      return jsonResponse(disconnectServiceAccountResponseSchema, {
        disconnected: true as const,
      });
    },
  );

  return app;
}
