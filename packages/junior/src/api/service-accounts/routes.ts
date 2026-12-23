import type { AppContext } from "@/app/context-types";
import { Hono } from "hono";
import {
  finishServiceAccountSignIn,
  startServiceAccountSignIn,
} from "@/chat/credentials/service-account";
import { logInfo } from "@/chat/logging";
import { escapeHtml } from "@/html-page";
import { htmlCallbackResponse } from "@/handlers/oauth-html";
import { jsonResponse } from "@/operations/http";
import type { OperationServices } from "@/operations/operation";
import type { JuniorApiEnv } from "@/operations/route-env";
import {
  serviceAccountParamsSchema,
  startServiceAccountSignInResponseSchema,
} from "../schema/service-account";
import { validateRequest } from "@/operations/validation";
import { requireAdmin } from "@/operations/viewer";
import { requirePlugin } from "./operations";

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

export const SERVICE_ACCOUNTS_API_PATH = "/api/service-accounts";

export function createServiceAccountRoutes(
  services: OperationServices,
): Hono<JuniorApiEnv> {
  const botName = services.app.config.bot.name;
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

  return app;
}
