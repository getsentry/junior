/**
 * MCP authorization pause orchestration.
 *
 * This module turns an MCP client auth challenge into Junior's paused-run
 * model: create provider auth state, privately present or reuse its link,
 * record pending auth, and abort the agent so the OAuth callback can resume
 * the same session.
 */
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
import type { ConversationPendingAuthState } from "@/chat/state/conversation";
import { recordAuthorizationRequested } from "@/chat/conversations/projection";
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

/**
 * The core Turn that waits on a sign-in. Its requests are events, not pending
 * auth, and its links name it. Only the core Turn's MCP sets it.
 */
export type CoreMcpTurn = CoreTurnLink & {
  /** The Turn's newest request for `provider`, which a link may reuse. */
  pendingAuth(
    provider: string,
  ): Promise<ConversationPendingAuthState | undefined>;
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
  pendingAuth?: ConversationPendingAuthState | undefined;
  getConfiguration: () => Record<string, unknown>;
  recordPendingAuth?:
    | ((
        pendingAuth: ConversationPendingAuthState | undefined,
      ) => void | Promise<void>)
    | undefined;
  /** When false, required auth hard-fails instead of pausing for an OAuth link. */
  interactiveAuthEnabled?: boolean;
  authorization?: OAuthAuthorization | undefined;
  coreTurn?: CoreMcpTurn | undefined;
}

export interface McpAuthOrchestration {
  authProviderFactory: (
    plugin: PluginDefinition,
  ) => Promise<OAuthClientProvider | undefined>;
  /** Return the plugin's service account when the actor has no connection of their own. */
  serviceAccountProviderFactory: (
    plugin: PluginDefinition,
  ) => Promise<OAuthClientProvider | undefined>;
  onAuthorizationRequired: (
    provider: string,
    context?: McpAuthorizationContext,
  ) => Promise<boolean>;
  getPendingPause: () => McpAuthorizationPauseError | undefined;
}

/** Create MCP authorization orchestration for a single agent run. */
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
    // An actor's own connection can see and do more, so it wins unless the
    // plugin uses only its service account.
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
    // Bot auth has no user OAuth session or authorization link. If the SDK
    // ever reports an unauthorized response from that non-interactive flow,
    // let the original MCP auth error surface without creating a user pause.
    if (botAuthProviders.has(provider)) {
      return false;
    }
    if (pendingPause) {
      return true;
    }

    const authSessionId = authSessionIdsByProvider.get(provider);
    const conversationId = input.conversationId;
    const sessionId = input.sessionId;
    const actorId = input.actorId;
    if (!authSessionId || !conversationId || !sessionId || !actorId) {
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
    // The callback deletes an authorization attempt when it finishes or expires,
    // so reuse a recent link only while its attempt still exists.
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

    const nextPendingAuth: ConversationPendingAuthState = {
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
        conversationId,
        previousPendingAuth: pendingAuth,
        nextPendingAuth,
      });
    } else {
      await deleteMcpAuthSession(app, authSessionId);
      await recordPendingAuth(nextPendingAuth);
    }
    await recordAuthorizationRequested(app, {
      conversationId,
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
