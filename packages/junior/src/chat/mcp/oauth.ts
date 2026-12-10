import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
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

/** Path of Junior's Client ID Metadata Document for `provider`. */
export function getMcpOAuthClientMetadataPath(provider: string): string {
  return `/api/oauth/client-metadata/mcp/${provider}`;
}

function requirePluginWithMcp(
  app: Pick<AppContext, "catalog">,
  provider: string,
): PluginDefinition {
  const plugin = app.catalog.getDefinition(provider);
  if (!plugin?.manifest.mcp) {
    throw new Error(`Plugin "${provider}" does not support MCP`);
  }
  return plugin;
}

/** Create one immutable provider authorization attempt for the active turn. */
export async function createMcpOAuthClientProvider(
  app: Pick<AppContext, "catalog" | "config" | "sql" | "state">,
  input: {
    provider: string;
    conversationId: string;
    destination?: Destination | undefined;
    source?: Source | undefined;
    sessionId: string;
    userId: string;
    userMessage: string;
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
      conversationId: input.conversationId,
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

/** Exchange a callback code while guarding every shared credential mutation. */
export async function finalizeMcpAuthorization(
  app: Pick<AppContext, "catalog" | "config" | "sql" | "state">,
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
  // A guard failure, such as a newer attempt, is Junior's own error, so the
  // caller gets it as is instead of as a provider error.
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
    authProvider,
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
