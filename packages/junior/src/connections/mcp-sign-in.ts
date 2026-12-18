import type { User } from "@sentry/junior-plugin-api";
import { escapeHtml } from "@/api/html";
import type { AppContext } from "@/app/context-types";
import { serviceAccountOnly } from "@/chat/credentials/service-account";
import { getDashboardSettingsLink } from "@/chat/dashboard-link";
import { logAudit, logException } from "@/chat/logging";
import {
  deleteMcpAuthSession,
  forgetMcpClientRegistration,
  getMcpAuthSession,
} from "@/chat/mcp/auth-store";
import {
  McpAuthorizationRequiredError,
  PluginMcpClient,
} from "@/chat/mcp/client";
import { getMcpProviderErrorAttributes } from "@/chat/mcp/errors";
import {
  createMcpOAuthClientProvider,
  finalizeMcpAuthorization,
} from "@/chat/mcp/oauth";
import { formatProviderLabel } from "@/chat/oauth-flow";
import type { PluginDefinition } from "@/chat/plugins/types";
import type { AuthenticatedRoute } from "@/dashboard-routes";
import { htmlCallbackResponse } from "@/handlers/oauth-html";

const CALLBACK_PATH = "/_junior/connections/:provider/callback";

type SignInApp = Pick<AppContext, "catalog" | "config" | "sql" | "state">;

export function hasMcpSignIn({ manifest }: PluginDefinition): boolean {
  const { mcp, oauth } = manifest;
  return Boolean(
    mcp && !oauth && !mcp.auth && !mcp.headers && !serviceAccountOnly(manifest),
  );
}

export async function startMcpSignIn(
  app: SignInApp,
  plugin: PluginDefinition,
  userId: string,
): Promise<
  { ok: true; authorizationUrl: string } | { ok: false; error: string }
> {
  const { displayName, name: provider } = plugin.manifest;
  const authProvider = await createMcpOAuthClientProvider(app, {
    provider,
    userId,
  });
  const client = new PluginMcpClient(app, plugin, { authProvider });
  try {
    await client.listTools();
    return { ok: false, error: `${displayName} did not ask for a sign-in.` };
  } catch (error) {
    if (!(error instanceof McpAuthorizationRequiredError)) throw error;
  } finally {
    await client.close();
  }
  const session = await getMcpAuthSession(app, authProvider.authSessionId);
  if (!session?.authorizationUrl) {
    throw new Error(`${provider} did not return an authorization URL`);
  }
  return { ok: true, authorizationUrl: session.authorizationUrl };
}

export function mcpConnectionCallback(
  app: Pick<AppContext, "config">,
  provider: string,
  search: string,
): Response {
  const url = new URL(
    CALLBACK_PATH.replace(":provider", encodeURIComponent(provider)) + search,
    app.config.deployment.baseUrl,
  );
  return new Response(null, {
    status: 302,
    headers: { "cache-control": "no-store", location: url.toString() },
  });
}

async function finishMcpSignIn(
  app: SignInApp,
  request: Request,
  user: User,
): Promise<Response> {
  const { pathname, searchParams } = new URL(request.url);
  const provider = pathname.split("/").at(-2) ?? "";
  const state = searchParams.get("state") ?? "";
  const page = (title: string, message: string, status: number) =>
    htmlCallbackResponse(escapeHtml(title), escapeHtml(message), status, {
      botName: app.config.bot.name,
      returnUrl: getDashboardSettingsLink(app),
    });

  const session = await getMcpAuthSession(app, state);
  if (
    !session ||
    session.threadId ||
    session.provider !== provider ||
    session.userId !== user.id
  ) {
    return page(
      "Authorization expired",
      "This sign-in expired, or another person started it. Start it again in Settings.",
      400,
    );
  }
  const label = formatProviderLabel(app, provider);
  const failed = (status: number) =>
    page(
      `${label} account not connected`,
      "The sign-in did not finish. Start it again in Settings.",
      status,
    );
  try {
    const code = searchParams.get("code");
    if (!code) {
      await forgetMcpClientRegistration(app, user.id, provider);
      return failed(400);
    }
    await finalizeMcpAuthorization(app, provider, state, code);
  } catch (error) {
    logException(error, "mcp.oauth_callback.failed", {
      "app.credential.provider": provider,
      ...getMcpProviderErrorAttributes(error),
    });
    return failed(500);
  } finally {
    await deleteMcpAuthSession(app, state);
  }
  logAudit("mcp.oauth_callback.completed", {
    "user.id": user.id,
    "app.actor.type": "user",
    "app.actor.id": user.id,
    "app.credential.provider": provider,
  });
  return page(
    `${label} account connected`,
    `Your ${label} account is connected.`,
    200,
  );
}

export function mcpConnectionCallbackRoute(app: SignInApp): AuthenticatedRoute {
  return {
    handler: async (request, user) => await finishMcpSignIn(app, request, user),
    method: "GET",
    path: CALLBACK_PATH,
  };
}
