import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { Destination, Source } from "@sentry/junior-plugin-api";
import { chooseMcpServiceAccount } from "@/chat/mcp/account-choice";
import { createJwtBearerMcpClientProvider } from "@/chat/mcp/jwt-bearer-provider";
import { McpToolError } from "@/chat/mcp/errors";
import { createMcpOAuthClientProvider } from "@/chat/mcp/oauth";
import {
  deleteMcpAuthSession,
  getMcpAuthSession,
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
import { AuthorizationFlowDisabledError } from "@/chat/credentials/auth-pause";
import {
  loadCompletedAuthorizationScopes,
  recordAuthorizationRequested,
} from "@/threads/projection";
import type { PluginDefinition } from "@/chat/plugins/types";
import type { McpAuthorizationContext } from "@/chat/mcp/tool-manager";
import { describeAuthorizationReason } from "@/turn-steps/auth-pause-response";

const MAX_SIGN_INS_FOR_MORE_SCOPE = 5;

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
    insufficientScope?: boolean,
  ) => Promise<boolean>;
  discardSignIn: (provider: string) => Promise<void>;
  getPendingPause: (provider: string) => McpSignInPause | undefined;
}

function signInCanAddScope(
  completedScopes: string[],
  scope: string | undefined,
): boolean {
  const asked = completedScopes.flatMap((completed) => completed.split(" "));
  return (
    completedScopes.length < MAX_SIGN_INS_FOR_MORE_SCOPE &&
    (scope ?? "").split(" ").some((item) => !asked.includes(item))
  );
}

export function createMcpAuthOrchestration(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "catalog">,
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
    insufficientScope = false,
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
    const authSession = await getMcpAuthSession(app, authSessionId);
    const scope =
      URL.parse(authSession?.authorizationUrl ?? "")?.searchParams.get(
        "scope",
      ) ?? undefined;
    const providerLabel = formatProviderLabel(app, provider);
    const requestId = authorizationId({ kind: "mcp", provider, sessionId });
    if (
      insufficientScope &&
      !signInCanAddScope(
        await loadCompletedAuthorizationScopes(app, {
          threadId,
          actorId,
          authorizationId: requestId,
        }),
        scope,
      )
    ) {
      await deleteMcpAuthSession(app, authSessionId);
      signIns.delete(provider);
      throw new McpToolError(
        `${providerLabel} still refuses this request for missing access, and the person already signed in during this Turn. The runtime sent no new sign-in link. Do not repeat the request. Tell the person that their ${providerLabel} sign-in does not give the access that it needs.`,
      );
    }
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
      authorizationId: requestId,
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
    insufficientScope = false,
  ): Promise<boolean> => {
    if (botAuthProviders.has(provider)) {
      return false;
    }
    let signIn = signIns.get(provider);
    if (!signIn) {
      signIn = requestSignIn(provider, context, insufficientScope);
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
