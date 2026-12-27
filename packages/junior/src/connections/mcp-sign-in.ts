import { escapeHtml } from "@/html-page";
import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import { serviceAccountOnly } from "@/chat/plugins/service-account-rules";
import { getDashboardSettingsLink } from "@/chat/dashboard-link";
import { logAudit, logException } from "@/chat/logging";
import {
  deleteMcpAuthSession,
  forgetMcpClientRegistration,
  getMcpAuthSession,
  MCP_AUTH_SESSION_TTL_MS,
  type McpAuthSessionState,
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
import { createOAuthGatewayLink } from "@/chat/oauth-gateway";
import type { PluginDefinition } from "@/chat/plugins/types";
import { htmlCallbackResponse } from "@/callback-page";

type SignInApp = Pick<BaseContext, "config" | "sql" | "state"> &
  Pick<PluginsContext, "catalog">;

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
  return {
    ok: true,
    authorizationUrl: await createMcpSignInLink(
      app,
      authProvider.authSessionId,
    ),
  };
}

export async function createMcpSignInLink(
  app: Pick<BaseContext, "config" | "state">,
  authSessionId: string,
): Promise<string> {
  const session = await getMcpAuthSession(app, authSessionId);
  if (!session?.authorizationUrl) {
    throw new Error("The MCP server did not return an authorization URL");
  }
  return await createOAuthGatewayLink(app, {
    authorizationUrl: session.authorizationUrl,
    credentialUserId: session.userId,
    expiresInMs: MCP_AUTH_SESSION_TTL_MS,
    provider: session.provider,
    state: authSessionId,
  });
}

export async function finishMcpSignIn(
  app: SignInApp,
  { authSessionId, provider, userId }: McpAuthSessionState,
  code: string | undefined,
): Promise<Response> {
  const label = formatProviderLabel(app, provider);
  const page = (title: string, message: string, status: number) =>
    htmlCallbackResponse(escapeHtml(title), escapeHtml(message), status, {
      botName: app.config.bot.name,
      returnUrl: getDashboardSettingsLink(app),
    });
  const failed = (status: number) =>
    page(
      `${label} account not connected`,
      "The sign-in did not finish. Start it again in Settings.",
      status,
    );
  try {
    if (!code) {
      await forgetMcpClientRegistration(app, userId, provider);
      return failed(400);
    }
    await finalizeMcpAuthorization(app, provider, authSessionId, code);
  } catch (error) {
    logException(error, "mcp.oauth_callback.failed", {
      "app.credential.provider": provider,
      ...getMcpProviderErrorAttributes(error),
    });
    return failed(500);
  } finally {
    await deleteMcpAuthSession(app, authSessionId);
  }
  logAudit("mcp.oauth_callback.completed", {
    "user.id": userId,
    "app.actor.type": "user",
    "app.actor.id": userId,
    "app.credential.provider": provider,
  });
  return page(
    `${label} account connected`,
    `Your ${label} account is connected.`,
    200,
  );
}
