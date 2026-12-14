import type { AppContext } from "@/app/context-types";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { Destination, Source } from "@sentry/junior-plugin-api";
import { serviceAccountOnly } from "@/chat/credentials/service-account";
import { createJwtBearerMcpClientProvider } from "@/chat/mcp/jwt-bearer-provider";
import { createMcpOAuthClientProvider } from "@/chat/mcp/oauth";
import {
  deleteMcpAuthSession,
  getMcpAuthSession,
  getMcpStoredOAuthCredentials,
  MCP_AUTH_SESSION_TTL_MS,
  patchMcpAuthSession,
} from "@/chat/mcp/auth-store";
import {
  createMcpServiceAccountClientProvider,
  getMcpServiceAccountCredentials,
} from "@/chat/mcp/service-account";
import {
  authorizationId,
  type OAuthAuthorization,
} from "@/chat/oauth-authorization";
import {
  deliverOAuthAuthorization,
  formatProviderLabel,
  type CoreTurnLink,
} from "@/chat/oauth-flow";
import {
  abandonReplacedPendingAuth,
  canReusePendingAuthLink,
} from "@/chat/services/pending-auth";
import {
  AuthorizationFlowDisabledError,
  AuthorizationPauseError,
} from "@/chat/services/auth-pause";
import type { ThreadPendingAuthState } from "@/chat/state/thread";
import { recordAuthorizationRequested } from "@/threads/projection";
import type { PluginDefinition } from "@/chat/plugins/types";
import type { McpAuthorizationContext } from "@/chat/mcp/tool-manager";
import { describeAuthorizationReason } from "@/chat/services/auth-pause-response";

export class McpAuthorizationPauseError extends AuthorizationPauseError {
  constructor(
    provider: string,
    providerDisplayName: string,
    disposition: "link_already_sent" | "link_sent",
    requestText?: string,
  ) {
    super("mcp", provider, providerDisplayName, disposition, requestText);
  }
}

export type CoreMcpTurn = CoreTurnLink & {
  pendingAuth(provider: string): Promise<ThreadPendingAuthState | undefined>;
};

export interface McpAuthOrchestrationInput {
  abortAgent: () => void;
  conversationId?: string;
  sessionId?: string;
  actorId?: string | undefined;
  channelId?: string | undefined;
  destination?: Destination;
  source?: Source;
  threadTs?: string | undefined;
  toolChannelId?: string | undefined;
  userMessage: string;
  pendingAuth?: ThreadPendingAuthState | undefined;
  getConfiguration: () => Record<string, unknown>;
  recordPendingAuth?:
    | ((
        pendingAuth: ThreadPendingAuthState | undefined,
      ) => void | Promise<void>)
    | undefined;
  interactiveAuthEnabled?: boolean;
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
  getPendingPause: () => McpAuthorizationPauseError | undefined;
}

export function createMcpAuthOrchestration(
  app: Pick<AppContext, "catalog" | "config" | "sql" | "state" | "stores">,
  input: McpAuthOrchestrationInput,
): McpAuthOrchestration {
  let pendingPause: McpAuthorizationPauseError | undefined;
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
    if (!input.conversationId || !input.sessionId || !input.actorId) {
      return undefined;
    }
    if (
      !input.recordPendingAuth &&
      !input.coreTurn &&
      input.interactiveAuthEnabled !== false
    ) {
      throw new Error(
        `Missing pending auth recorder for MCP authorization pause "${plugin.manifest.name}"`,
      );
    }

    const provider = await createMcpOAuthClientProvider(app, {
      provider: plugin.manifest.name,
      conversationId: input.conversationId,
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
              conversationId: input.coreTurn.conversationId,
              turnId: input.coreTurn.turnId,
            },
          }
        : undefined),
    });
    authSessionIdsByProvider.set(plugin.manifest.name, provider.authSessionId);
    return provider;
  };

  const serviceAccountProviderFactory = async (
    plugin: PluginDefinition,
  ): Promise<OAuthClientProvider | undefined> => {
    const provider = plugin.manifest.name;
    if (!plugin.manifest.accounts?.serviceAccount) {
      return undefined;
    }
    if (
      !serviceAccountOnly(plugin.manifest) &&
      input.actorId &&
      (await getMcpStoredOAuthCredentials(app, input.actorId, provider))?.tokens
    ) {
      return undefined;
    }
    const credentials = await getMcpServiceAccountCredentials(app, provider);
    return credentials
      ? createMcpServiceAccountClientProvider(app, provider, credentials)
      : undefined;
  };

  const onAuthorizationRequired = async (
    provider: string,
    context?: McpAuthorizationContext,
  ): Promise<boolean> => {
    if (botAuthProviders.has(provider)) {
      return false;
    }
    if (pendingPause) {
      return true;
    }

    const authSessionId = authSessionIdsByProvider.get(provider);
    const threadId = input.conversationId;
    const sessionId = input.sessionId;
    const actorId = input.actorId;
    if (!authSessionId || !threadId || !sessionId || !actorId) {
      throw new Error(
        `Missing MCP auth session context for plugin "${provider}"`,
      );
    }
    if (input.interactiveAuthEnabled === false) {
      await deleteMcpAuthSession(app, authSessionId);
      throw new AuthorizationFlowDisabledError("mcp", provider);
    }
    const recordPendingAuth = input.coreTurn
      ? async () => {}
      : input.recordPendingAuth;
    if (!recordPendingAuth) {
      throw new Error(
        `Missing pending auth recorder for MCP authorization pause "${provider}"`,
      );
    }

    const pendingAuth = input.coreTurn
      ? await input.coreTurn.pendingAuth(provider)
      : input.pendingAuth;
    const reusedAuthSessionId =
      pendingAuth?.kind === "mcp" &&
      canReusePendingAuthLink({
        pendingAuth,
        kind: "mcp",
        provider,
        actorId,
        sessionId,
      }) &&
      (await getMcpAuthSession(app, pendingAuth.authSessionId))
        ? pendingAuth.authSessionId
        : undefined;
    const reusingPendingLink = reusedAuthSessionId !== undefined;
    const activeAuthSessionId = reusedAuthSessionId ?? authSessionId;
    await patchMcpAuthSession(app, activeAuthSessionId, {
      configuration: { ...input.getConfiguration() },
      toolChannelId: input.toolChannelId ?? input.channelId,
    });

    const providerLabel = formatProviderLabel(app, provider);

    const nextPendingAuth: ThreadPendingAuthState = {
      authSessionId: activeAuthSessionId,
      kind: "mcp",
      provider,
      actorId,
      sessionId,
      linkSentAtMs: reusingPendingLink ? pendingAuth!.linkSentAtMs : Date.now(),
    };

    if (!reusingPendingLink) {
      const authSession = await getMcpAuthSession(app, authSessionId);
      if (!authSession?.authorizationUrl) {
        throw new Error(
          `Missing MCP authorization URL for plugin "${provider}"`,
        );
      }
      await recordPendingAuth(nextPendingAuth);
      const authorizationRequest = {
        authorizationUrl: authSession.authorizationUrl,
        label: `Connect your ${providerLabel} account`,
        completionText: "Once you've authorized, I'll continue automatically.",
        expiresInMs: MCP_AUTH_SESSION_TTL_MS,
      };
      const delivery = await deliverOAuthAuthorization(
        app,
        authorizationRequest,
        {
          authorization: input.authorization,
          channelId: authSession.channelId,
          threadTs: authSession.threadTs,
          userId: authSession.userId,
        },
      );
      if (!delivery) {
        await deleteMcpAuthSession(app, authSessionId);
        await recordPendingAuth(pendingAuth);
        throw new Error(
          `Unable to deliver MCP authorization link for plugin "${provider}"`,
        );
      }
      await abandonReplacedPendingAuth(app, {
        conversationId: threadId,
        previousPendingAuth: pendingAuth,
        nextPendingAuth,
      });
    } else {
      await deleteMcpAuthSession(app, authSessionId);
      await recordPendingAuth(nextPendingAuth);
    }
    await recordAuthorizationRequested(app, {
      conversationId: threadId,
      kind: "mcp",
      provider,
      actorId,
      authorizationId: authorizationId({
        kind: "mcp",
        provider,
        sessionId,
      }),
      delivery: reusingPendingLink
        ? "private_link_reused"
        : "private_link_sent",
      ...(input.coreTurn
        ? {
            link: {
              turnId: sessionId,
              expiresAtMs:
                nextPendingAuth.linkSentAtMs + MCP_AUTH_SESSION_TTL_MS,
              authSessionId: activeAuthSessionId,
            },
          }
        : undefined),
    });
    pendingPause = new McpAuthorizationPauseError(
      provider,
      providerLabel,
      reusingPendingLink ? "link_already_sent" : "link_sent",
      describeAuthorizationReason(context) ?? input.userMessage,
    );
    input.abortAgent();
    return true;
  };

  return {
    authProviderFactory,
    serviceAccountProviderFactory,
    onAuthorizationRequired,
    getPendingPause: () => pendingPause,
  };
}
