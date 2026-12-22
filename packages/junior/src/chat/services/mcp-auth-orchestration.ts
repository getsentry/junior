import type { AppContext } from "@/app/context-types";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { Destination, Source } from "@sentry/junior-plugin-api";
import { chooseMcpServiceAccount } from "@/chat/mcp/account-choice";
import { createJwtBearerMcpClientProvider } from "@/chat/mcp/jwt-bearer-provider";
import { recordSignInTokens } from "@/chat/credentials/sign-in-tokens";
import { createMcpOAuthClientProvider } from "@/chat/mcp/oauth";
import {
  deleteMcpAuthSession,
  getMcpAuthSession,
  getMcpStoredOAuthCredentials,
  MCP_AUTH_SESSION_TTL_MS,
  patchMcpAuthSession,
} from "@/chat/mcp/auth-store";
import {
  authorizationId,
  type OAuthAuthorization,
} from "@/chat/oauth-authorization";
import {
  deliverOAuthAuthorization,
  formatProviderLabel,
  type CoreTurnLink,
} from "@/chat/oauth-flow";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
import { recordAuthorizationRequested } from "@/threads/projection";
import type { PluginDefinition } from "@/chat/plugins/types";
import type { McpAuthorizationContext } from "@/chat/mcp/tool-manager";
import { describeAuthorizationReason } from "@/chat/services/auth-pause-response";

export type McpSignInPause = {
  provider: string;
  providerLabel: string;
  reused: boolean;
  linkExpiresAtMs: number;
  requestText: string;
};

export type CoreMcpTurn = CoreTurnLink & {
  reusableLink(
    provider: string,
    scope: string | undefined,
  ): Promise<{ authSessionId: string; expiresAtMs: number } | undefined>;
};

export interface McpAuthOrchestrationInput {
  threadId?: string;
  sessionId?: string;
  actorId?: string | undefined;
  channelId?: string | undefined;
  destination?: Destination;
  source?: Source;
  threadTs?: string | undefined;
  toolChannelId?: string | undefined;
  userMessage: string;
  getConfiguration: () => Record<string, unknown>;
  authorization?: OAuthAuthorization | undefined;
  coreTurn?: CoreMcpTurn | undefined;
}

export interface McpAuthOrchestration {
  authProviderFactory: (
    plugin: PluginDefinition,
  ) => Promise<OAuthClientProvider | undefined>;
  serviceAccountProviderFactory: (
    plugin: PluginDefinition,
  ) => Promise<OAuthClientProvider | undefined>;
  onAuthorizationRequired: (
    provider: string,
    context?: McpAuthorizationContext,
  ) => Promise<boolean>;
  discardSignIn: (provider: string) => Promise<void>;
  getPendingPause: (provider: string) => McpSignInPause | undefined;
}

export function createMcpAuthOrchestration(
  app: Pick<AppContext, "catalog" | "config" | "sql" | "state" | "stores">,
  input: McpAuthOrchestrationInput,
): McpAuthOrchestration {
  const pendingPauses = new Map<string, McpSignInPause>();
  const signIns = new Map<string, Promise<boolean>>();
  const authSessionIdsByProvider = new Map<string, string>();
  const botAuthProviders = new Set<string>();

  const authProviderFactory = async (
    plugin: PluginDefinition,
  ): Promise<OAuthClientProvider | undefined> => {
    const mcp = plugin.manifest.mcp;
    if (mcp?.auth) {
      botAuthProviders.add(plugin.manifest.name);
      return createJwtBearerMcpClientProvider(
        app,
        plugin.manifest.name,
        mcp.url,
        mcp.auth,
      );
    }
    if (!input.threadId || !input.sessionId || !input.actorId) {
      return undefined;
    }

    const provider = await createMcpOAuthClientProvider(app, {
      provider: plugin.manifest.name,
      threadId: input.threadId,
      destination: input.destination,
      source: input.source,
      sessionId: input.sessionId,
      userId: input.actorId,
      userMessage: input.userMessage,
      ...(input.channelId ? { channelId: input.channelId } : undefined),
      ...(input.threadTs ? { threadTs: input.threadTs } : undefined),
      ...(input.toolChannelId
        ? { toolChannelId: input.toolChannelId }
        : undefined),
      configuration: input.getConfiguration(),
      createAuthorizationState: input.authorization?.createState,
      ...(input.coreTurn
        ? {
            coreTurn: {
              threadId: input.coreTurn.threadId,
              turnId: input.coreTurn.turnId,
            },
          }
        : undefined),
    });
    authSessionIdsByProvider.set(plugin.manifest.name, provider.authSessionId);
    return provider;
  };

  const requestSignIn = async (
    provider: string,
    context?: McpAuthorizationContext,
  ): Promise<boolean> => {
    const authSessionId = authSessionIdsByProvider.get(provider);
    const { threadId, sessionId, actorId, coreTurn } = input;
    if (!authSessionId || !threadId || !sessionId || !actorId) {
      throw new Error(
        `Missing MCP auth session context for plugin "${provider}"`,
      );
    }
    if (!coreTurn) {
      await deleteMcpAuthSession(app, authSessionId);
      throw new AuthorizationFlowDisabledError("mcp", provider);
    }
    const [authSession, credentials] = await Promise.all([
      getMcpAuthSession(app, authSessionId),
      getMcpStoredOAuthCredentials(app, actorId, provider),
    ]);
    const scope = authSession?.authorizationUrl
      ? (new URL(authSession.authorizationUrl).searchParams.get("scope") ??
        undefined)
      : undefined;
    await recordSignInTokens(
      app,
      { turnId: sessionId, kind: "mcp", provider, userId: actorId },
      credentials?.tokens?.access_token,
    );
    const link = await coreTurn.reusableLink(provider, scope);
    const reused =
      link && (await getMcpAuthSession(app, link.authSessionId))
        ? link
        : undefined;
    const activeAuthSessionId = reused?.authSessionId ?? authSessionId;
    await patchMcpAuthSession(app, activeAuthSessionId, {
      configuration: { ...input.getConfiguration() },
      toolChannelId: input.toolChannelId ?? input.channelId,
    });
    const providerLabel = formatProviderLabel(app, provider);
    if (reused) {
      await deleteMcpAuthSession(app, authSessionId);
    } else {
      if (!authSession?.authorizationUrl) {
        throw new Error(
          `Missing MCP authorization URL for plugin "${provider}"`,
        );
      }
      const delivery =
        input.authorization &&
        (await deliverOAuthAuthorization(
          app,
          {
            authorizationUrl: authSession.authorizationUrl,
            label: `Connect your ${providerLabel} account`,
            completionText:
              "Once you've authorized, I'll continue automatically.",
            expiresInMs: MCP_AUTH_SESSION_TTL_MS,
          },
          {
            authorization: input.authorization,
            kind: "mcp",
            provider,
            state: authSession.authSessionId,
            userId: authSession.userId,
          },
        ));
      if (!delivery) {
        await deleteMcpAuthSession(app, authSessionId);
        throw new Error(
          `Unable to deliver MCP authorization link for plugin "${provider}"`,
        );
      }
    }
    const linkExpiresAtMs =
      reused?.expiresAtMs ?? Date.now() + MCP_AUTH_SESSION_TTL_MS;
    await recordAuthorizationRequested(app, {
      threadId,
      kind: "mcp",
      provider,
      actorId,
      authorizationId: authorizationId({ kind: "mcp", provider, sessionId }),
      delivery: reused ? "private_link_reused" : "private_link_sent",
      link: {
        turnId: sessionId,
        ...(scope ? { scope } : undefined),
        expiresAtMs: linkExpiresAtMs,
        authSessionId: activeAuthSessionId,
      },
    });
    pendingPauses.set(provider, {
      provider,
      providerLabel,
      reused: reused !== undefined,
      linkExpiresAtMs,
      requestText: describeAuthorizationReason(context) ?? input.userMessage,
    });
    return true;
  };

  const onAuthorizationRequired = async (
    provider: string,
    context?: McpAuthorizationContext,
  ): Promise<boolean> => {
    if (botAuthProviders.has(provider)) {
      return false;
    }
    let signIn = signIns.get(provider);
    if (!signIn) {
      signIn = requestSignIn(provider, context);
      signIns.set(provider, signIn);
    }
    return await signIn;
  };

  const discardSignIn = async (provider: string): Promise<void> => {
    const authSessionId = authSessionIdsByProvider.get(provider);
    if (!authSessionId) return;
    authSessionIdsByProvider.delete(provider);
    await deleteMcpAuthSession(app, authSessionId);
  };

  return {
    authProviderFactory,
    serviceAccountProviderFactory: async (plugin) =>
      await chooseMcpServiceAccount(app, plugin, input.actorId),
    onAuthorizationRequired,
    discardSignIn,
    getPendingPause: (provider) => pendingPauses.get(provider),
  };
}
