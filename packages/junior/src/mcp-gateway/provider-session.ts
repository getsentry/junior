import type {
  ProviderProblem,
  ProviderSession,
} from "@sentry/junior-mcp-gateway";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { AppContext } from "@/app/context-types";
import type { WebActor } from "@/chat/actor";
import { chooseMcpServiceAccount } from "@/chat/mcp/account-choice";
import { getMcpStoredOAuthCredentials } from "@/chat/mcp/auth-store";
import { McpAuthorizationRequiredError } from "@/chat/mcp/client";
import {
  McpProviderError,
  McpServiceAccountToolError,
  McpToolError,
} from "@/chat/mcp/errors";
import { createJwtBearerMcpClientProvider } from "@/chat/mcp/jwt-bearer-provider";
import { createMcpOAuthClientProvider } from "@/chat/mcp/oauth";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import { runBeforeMcpToolHook } from "@/chat/plugins/before-mcp-tool-hook";
import type { PluginDefinition } from "@/chat/plugins/types";
import { readActorIdentity } from "@/chat/identities/viewer";
import { isToolInputError } from "@/chat/tool-support/tool-input-error";
import { hasMcpSignIn } from "@/connections/mcp-sign-in";

export interface GatewayViewer {
  actor: WebActor;
  agentName: string;
  clientId: string;
}

async function chooseOwnAccount(
  app: AppContext,
  { manifest }: PluginDefinition,
  userId: string,
): Promise<OAuthClientProvider | undefined> {
  const { mcp, name: provider } = manifest;
  if (mcp?.auth) {
    return createJwtBearerMcpClientProvider(app, provider, mcp.url, mcp.auth);
  }
  const credentials = await getMcpStoredOAuthCredentials(app, userId, provider);
  return credentials?.tokens
    ? await createMcpOAuthClientProvider(app, { provider, userId })
    : undefined;
}

function knownProblem(
  app: AppContext,
  provider: string,
  error: unknown,
): ProviderProblem | undefined {
  const plugin = app.catalog.getDefinition(provider);
  const refused =
    error instanceof McpAuthorizationRequiredError ||
    error instanceof McpServiceAccountToolError ||
    (error instanceof McpProviderError && error.status === 401);
  if (refused && plugin && hasMcpSignIn(plugin)) return "needs_sign_in";
  if (error instanceof McpToolError) return { error: error.message };
  if (error instanceof Error && isToolInputError(error)) {
    return { error: error.message };
  }
  return undefined;
}

export function openProviderSession(
  app: AppContext,
  { actor, agentName, clientId }: GatewayViewer,
): ProviderSession {
  const { userId } = actor;
  const manager = new McpToolManager(app, app.catalog.getMcpProviders(), {
    registrations: app.plugins,
    auditAttributes: { "app.mcp.client_id": clientId },
    authProviderFactory: (plugin) => chooseOwnAccount(app, plugin, userId),
    serviceAccountProviderFactory: (plugin) =>
      chooseMcpServiceAccount(app, plugin, userId),
    beforeToolCall: async (tool) =>
      await runBeforeMcpToolHook(app, {
        agentName,
        plugins: app.plugins,
        resolveWorkOwner: async () => ({
          kind: "person",
          actor,
          ...(await readActorIdentity(app, actor)),
        }),
        tool,
      }),
  });
  const useProvider = async <T>(
    provider: string,
    use: (tools: ReturnType<McpToolManager["getResolvedActiveTools"]>) => T,
  ): Promise<Awaited<T> | ProviderProblem> => {
    try {
      await manager.activateProvider(provider);
      return await use(
        manager.getResolvedActiveTools({ provider, withWrapped: true }),
      );
    } catch (error) {
      const problem = knownProblem(app, provider, error);
      if (!problem) throw error;
      return problem;
    }
  };
  return {
    async callTool({ arguments: args, provider, signal, tool: name }) {
      return await useProvider(provider, async (tools) => {
        const tool = tools.find(({ rawName }) => rawName === name);
        if (!tool) throw new Error(`${provider} has no tool ${name}`);
        const {
          content,
          files = [],
          structuredContent,
        } = await tool.execute(args, { signal });
        return {
          content: [
            ...content,
            ...files.map((resource) => ({
              type: "resource" as const,
              resource,
            })),
          ],
          structuredContent,
        };
      });
    },
    close: () => manager.close(),
    async listTools(provider) {
      return await useProvider(provider, (tools) =>
        tools.map(
          ({ annotations, description, parameters, rawName, title }) => ({
            name: rawName,
            title,
            description,
            inputSchema: { ...parameters, type: "object" as const },
            annotations,
          }),
        ),
      );
    },
  };
}
