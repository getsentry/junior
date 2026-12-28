import type { PluginsContext } from "@/chat/plugins/context";
import type { BaseContext } from "@/base-context";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import {
  type PluginMcpContent,
  type PluginViewerMcp,
  untilAborted,
} from "@sentry/junior-plugin-api";
import type { PluginDefinition } from "@/chat/plugins/types";
import { getMcpStoredOAuthCredentials } from "./auth-store";
import { McpAuthorizationRequiredError, PluginMcpClient } from "./client";
import { getMcpOAuthCallbackPath } from "./oauth";
import type { McpLoginOwner } from "./token-refresh";
import {
  createClientMetadata,
  readMcpClientInformation,
} from "./oauth-provider";

function viewerAuthProvider(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  plugin: PluginDefinition,
  userId: string,
): OAuthClientProvider & { mcpLoginOwner(): Promise<McpLoginOwner> } {
  const provider = plugin.manifest.name;
  const baseUrl = app.config.deployment.baseUrl;
  if (!baseUrl) {
    throw new Error(
      "Cannot determine base URL (set JUNIOR_BASE_URL or deploy to Vercel)",
    );
  }
  const callbackUrl = `${baseUrl}${getMcpOAuthCallbackPath(provider)}`;
  return {
    redirectUrl: callbackUrl,
    clientMetadata: createClientMetadata(app, callbackUrl),
    clientInformation: async () =>
      await readMcpClientInformation(app, {
        callbackUrl,
        oauthClient: plugin.manifest.mcp?.oauthClient,
        provider,
        userId,
      }),
    saveClientInformation: () => {
      throw new Error(`A ${provider} viewer read cannot register a client`);
    },
    tokens: async () =>
      (await getMcpStoredOAuthCredentials(app, userId, provider))?.tokens,
    saveTokens: () => undefined,
    discoveryState: async () =>
      (await getMcpStoredOAuthCredentials(app, userId, provider))
        ?.discoveryState,
    invalidateCredentials: () => undefined,
    redirectToAuthorization: () => undefined,
    saveCodeVerifier: () => undefined,
    codeVerifier: () => {
      throw new Error(`A ${provider} viewer read has no sign-in`);
    },
    mcpLoginOwner: async () => ({ provider, userId }),
  };
}

function providerContent(
  content: ReadonlyArray<{ type: string }>,
): PluginMcpContent[] {
  return content.flatMap((part): PluginMcpContent[] => {
    if (part.type === "text" && "text" in part) {
      return [{ type: "text", text: String(part.text) }];
    }
    if (part.type === "image" && "data" in part && "mimeType" in part) {
      return [
        {
          type: "image",
          data: String(part.data),
          mimeType: String(part.mimeType),
        },
      ];
    }
    return [];
  });
}

export function createViewerMcp(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "catalog">,
  provider: string,
  userId: string,
  signal?: AbortSignal,
): PluginViewerMcp {
  return {
    callTool: async (input) =>
      await untilAborted(callViewerTool(app, provider, userId, input), signal),
  };
}

async function callViewerTool(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "catalog">,
  provider: string,
  userId: string,
  input: Parameters<PluginViewerMcp["callTool"]>[0],
): ReturnType<PluginViewerMcp["callTool"]> {
  const plugin = app.catalog.getDefinition(provider);
  if (!plugin?.manifest.mcp) {
    throw new Error(`Plugin "${provider}" does not support MCP`);
  }
  if (!plugin.manifest.mcp.viewerTools?.includes(input.name)) {
    throw new Error(
      `Plugin ${provider} does not allow MCP tool ${input.name} for viewer reads`,
    );
  }
  if (!(await getMcpStoredOAuthCredentials(app, userId, provider))?.tokens) {
    return { status: "not_connected" };
  }
  const client = new PluginMcpClient(app, plugin, {
    authProvider: viewerAuthProvider(app, plugin, userId),
  });
  try {
    const tool = (await client.listTools()).find(
      (candidate) => candidate.name === input.name,
    );
    if (tool?.annotations?.readOnlyHint !== true) {
      throw new Error(`MCP tool ${provider}/${input.name} is not read-only`);
    }
    const result = await client.callTool(input.name, input.arguments ?? {});
    const content = Array.isArray(result.content)
      ? providerContent(result.content)
      : [];
    if (result.isError) {
      const message = content
        .flatMap((part) => (part.type === "text" ? [part.text] : []))
        .join("\n")
        .trim();
      return {
        status: "error",
        message: message || "MCP tool call failed",
      };
    }
    return {
      status: "success",
      content,
      ...(result.structuredContent !== undefined
        ? { structuredContent: result.structuredContent }
        : undefined),
    };
  } catch (error) {
    if (error instanceof McpAuthorizationRequiredError) {
      return { status: "not_connected" };
    }
    throw error;
  } finally {
    await client.close().catch(() => undefined);
  }
}
