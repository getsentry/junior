import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import { randomUUID } from "node:crypto";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import type { Destination, Source } from "@sentry/junior-plugin-api";
import type { CoreTurnLink } from "@/chat/oauth-flow";
import { fetchWithBoundedOAuthErrorBodies } from "@/chat/oauth-response";
import type { PluginDefinition } from "@/chat/plugins/types";
import { getMcpAuthSession, type McpAuthSessionState } from "./auth-store";
import { StateBackedMcpOAuthClientProvider } from "./oauth-provider";
import { toMcpProviderError } from "./errors";
import { resolvePluginHeaderEnvRefs } from "@/chat/plugins/auth/api-headers-broker";

export function getMcpOAuthCallbackPath(provider: string): string {
  return `/api/oauth/callback/mcp/${provider}`;
}

export function getMcpOAuthClientMetadataPath(provider: string): string {
  return `/api/oauth/client-metadata/mcp/${provider}`;
}

function requirePluginWithMcp(
  app: Pick<PluginsContext, "catalog">,
  provider: string,
): PluginDefinition {
  const plugin = app.catalog.getDefinition(provider);
  if (!plugin?.manifest.mcp) {
    throw new Error(`Plugin "${provider}" does not support MCP`);
  }
  return plugin;
}

export async function createMcpOAuthClientProvider(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "catalog">,
  input: {
    provider: string;
    threadId?: string | undefined;
    destination?: Destination | undefined;
    source?: Source | undefined;
    sessionId?: string | undefined;
    userId: string;
    userMessage?: string | undefined;
    channelId?: string;
    threadTs?: string;
    toolChannelId?: string;
    configuration?: Record<string, unknown>;
    createAuthorizationState?: (() => Promise<string>) | undefined;
    coreTurn?: CoreTurnLink | undefined;
  },
): Promise<StateBackedMcpOAuthClientProvider> {
  const plugin = requirePluginWithMcp(app, input.provider);

  const baseUrl = app.config.deployment.baseUrl;
  if (!baseUrl) {
    throw new Error(
      "Cannot determine base URL (set JUNIOR_BASE_URL or deploy to Vercel)",
    );
  }

  const authSessionId = input.createAuthorizationState
    ? await input.createAuthorizationState()
    : randomUUID();

  return new StateBackedMcpOAuthClientProvider(
    app,
    authSessionId,
    `${baseUrl}${getMcpOAuthCallbackPath(input.provider)}`,
    {
      provider: input.provider,
      userId: input.userId,
      threadId: input.threadId,
      ...(input.destination ? { destination: input.destination } : undefined),
      ...(input.source ? { source: input.source } : undefined),
      sessionId: input.sessionId,
      userMessage: input.userMessage,
      ...(input.channelId ? { channelId: input.channelId } : undefined),
      ...(input.threadTs ? { threadTs: input.threadTs } : undefined),
      ...(input.toolChannelId
        ? { toolChannelId: input.toolChannelId }
        : undefined),
      ...(input.configuration
        ? { configuration: input.configuration }
        : undefined),
      ...(input.coreTurn ? { coreTurn: input.coreTurn } : undefined),
    },
    undefined,
    plugin.manifest.mcp?.oauthClient,
    `${baseUrl}${getMcpOAuthClientMetadataPath(input.provider)}`,
  );
}

function keepingStoredTokens(
  provider: OAuthClientProvider,
): OAuthClientProvider {
  const invalidateCredentials: OAuthClientProvider["invalidateCredentials"] =
    async (scope) => {
      if (scope === "tokens") return;
      if (scope !== "all") {
        await provider.invalidateCredentials?.(scope);
        return;
      }
      await provider.invalidateCredentials?.("client");
      await provider.invalidateCredentials?.("discovery");
    };
  return new Proxy(provider, {
    get: (target, key: keyof OAuthClientProvider) =>
      key === "invalidateCredentials" ? invalidateCredentials : target[key],
  });
}

export async function finalizeMcpAuthorization(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "catalog">,
  provider: string,
  authSessionId: string,
  authorizationCode: string,
  runCredentialMutation?: <T>(mutation: () => Promise<T>) => Promise<T>,
): Promise<McpAuthSessionState> {
  const plugin = requirePluginWithMcp(app, provider);
  const mcp = plugin.manifest.mcp;
  if (!mcp) {
    throw new Error(`Plugin "${provider}" does not support MCP`);
  }
  const session = await getMcpAuthSession(app, authSessionId);
  if (!session) {
    throw new Error(`Unknown MCP auth session: ${authSessionId}`);
  }
  if (session.provider !== provider) {
    throw new Error(
      `MCP auth session provider mismatch: expected "${provider}", got "${session.provider}"`,
    );
  }

  const baseUrl = app.config.deployment.baseUrl;
  if (!baseUrl) {
    throw new Error(
      "Cannot determine base URL (set JUNIOR_BASE_URL or deploy to Vercel)",
    );
  }

  const callbackUrl = `${baseUrl}${getMcpOAuthCallbackPath(provider)}`;
  let guardFailure: unknown;
  const guardedMutation = runCredentialMutation
    ? async <T>(mutation: () => Promise<T>): Promise<T> => {
        try {
          return await runCredentialMutation(mutation);
        } catch (error) {
          guardFailure = error;
          throw error;
        }
      }
    : undefined;
  const authProvider = new StateBackedMcpOAuthClientProvider(
    app,
    authSessionId,
    callbackUrl,
    undefined,
    guardedMutation,
    mcp.oauthClient,
  );
  const headers = mcp.headers
    ? resolvePluginHeaderEnvRefs(app, provider, mcp.headers, "MCP header")
    : undefined;
  let providerStatus: number | undefined;
  const transport = new StreamableHTTPClientTransport(new URL(mcp.url), {
    ...(headers ? { requestInit: { headers } } : undefined),
    authProvider: keepingStoredTokens(authProvider),
    fetch: fetchWithBoundedOAuthErrorBodies(undefined, (status) => {
      providerStatus = status;
    }),
  });

  let failure: unknown;
  try {
    await transport.finishAuth(authorizationCode);
  } catch (error) {
    failure =
      guardFailure ??
      toMcpProviderError(error, {
        phase: "oauth_callback",
        provider,
        resourceHost: new URL(mcp.url).hostname,
        status: providerStatus,
      });
  }
  try {
    await transport.close();
  } catch (error) {
    failure ??= toMcpProviderError(error, {
      phase: "oauth_callback",
      provider,
      resourceHost: new URL(mcp.url).hostname,
    });
  }
  if (failure) {
    throw failure;
  }

  const nextSession = await getMcpAuthSession(app, authSessionId);
  if (!nextSession) {
    throw new Error(`Unknown MCP auth session: ${authSessionId}`);
  }

  return nextSession;
}
