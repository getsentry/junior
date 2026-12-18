import {
  loadConnectedMcpProviders,
  recordMcpProviderConnected,
} from "@/threads/projection";
import {
  credentialAuditAttributes,
  credentialAuditSource,
} from "@/chat/credentials/audit";
import { credentialUserSubjectId } from "@/chat/credentials/context";
import { mapBounded } from "@/fan-out";
import { logWarn } from "@/chat/logging";
import { McpAuthorizationRequiredError } from "@/chat/mcp/client";
import {
  getMcpAwareTelemetryMessage,
  getMcpProviderErrorAttributes,
  McpServiceAccountRequiredError,
} from "@/chat/mcp/errors";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import type { PluginHookRunner } from "@/chat/plugins/hooks/runner";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import {
  createMcpAuthOrchestration,
  type McpAuthorizationPauseError,
} from "@/chat/services/mcp-auth-orchestration";
import {
  toActiveMcpCatalogSummaries,
  type ActiveMcpCatalogSummary,
} from "@/chat/tool-support/skill/mcp-tool-summary";
import type { ClaimedTurn } from "@/core/turn/state";
import type { SignInWaiter } from "./auth-gate";
import type { McpSignIn } from "./mcp-sign-in";
import type { TurnRequester } from "./requester";
import { requestText, type TurnContextDeps } from "./turn-context";

export type TurnMcp = {
  manager: McpToolManager;
  restore(): Promise<ActiveMcpCatalogSummary[]>;
  pendingSignIn(
    provider: string,
  ): { pause: McpAuthorizationPauseError; waiter: SignInWaiter } | undefined;
  close(): Promise<void>;
};

export function openTurnMcp(
  deps: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
  { inputs, requester, credentialContext }: TurnRequester,
  {
    pluginHooks,
    threadPrivacy,
    signIn,
  }: {
    pluginHooks: Pick<PluginHookRunner, "beforeMcpTool" | "afterMcpTool">;
    threadPrivacy: ThreadPrivacy | undefined;
    signIn: McpSignIn | undefined;
  },
): TurnMcp {
  const { app } = deps;
  const { threadId } = turn;
  const credentialSubjectId = credentialUserSubjectId(credentialContext);
  const mcpAuth = createMcpAuthOrchestration(app, {
    threadId,
    sessionId: turn.turnId,
    actorId: credentialSubjectId,
    source: requester.source,
    userMessage: requestText(inputs),
    getConfiguration: () => ({}),
    ...signIn?.input,
  });
  const signInProviders = new Set<string>();
  const manager = new McpToolManager(app, app.catalog.getMcpProviders(), {
    registrations: app.plugins,
    auditAttributes: credentialAuditAttributes(
      credentialAuditSource(requester.source),
    ),
    authProviderFactory: mcpAuth.authProviderFactory,
    serviceAccountProviderFactory: mcpAuth.serviceAccountProviderFactory,
    onAuthorizationRequired: async (provider, _error, context) => {
      const handled = await mcpAuth.onAuthorizationRequired(provider, context);
      if (handled) signInProviders.add(provider);
      return handled;
    },
    beforeToolCall: (input) =>
      pluginHooks.beforeMcpTool({ ...input, threadId }),
    onToolSuccess: (input) => pluginHooks.afterMcpTool({ ...input, threadId }),
  });
  const recordConnected = async (provider: string) => {
    if (!credentialSubjectId) return;
    await recordMcpProviderConnected(app, {
      threadId,
      provider,
      credentialSubjectId,
    });
  };
  return {
    manager,
    async restore() {
      const connected = credentialSubjectId
        ? await loadConnectedMcpProviders(app, {
            threadId,
            credentialSubjectId,
          })
        : [];
      const needsSignIn: ActiveMcpCatalogSummary[] = [];
      await mapBounded(connected, async (provider) => {
        try {
          if (
            await manager.activateProvider(provider, undefined, {
              signIn: false,
            })
          ) {
            await recordConnected(provider);
          }
        } catch (error) {
          if (error instanceof McpAuthorizationRequiredError) {
            await mcpAuth.discardSignIn(provider);
            needsSignIn.push({ provider, needs_sign_in: true });
          } else if (!(error instanceof McpServiceAccountRequiredError)) {
            throw error;
          }
        }
      });
      return [
        ...toActiveMcpCatalogSummaries(manager.getActiveToolCatalog()),
        ...needsSignIn,
      ].sort((left, right) => left.provider.localeCompare(right.provider));
    },
    pendingSignIn(provider) {
      const pause = mcpAuth.getPendingPause();
      return pause && signIn && signInProviders.has(provider)
        ? { pause, waiter: signIn.waiter }
        : undefined;
    },
    async close() {
      try {
        await mapBounded(manager.getActiveProviders(), recordConnected);
      } finally {
        await manager.close().catch((closeError: unknown) => {
          logWarn("mcp.tool_manager.close.failed", {
            ...getMcpProviderErrorAttributes(closeError),
            "exception.message": getMcpAwareTelemetryMessage(
              closeError,
              threadPrivacy,
            ),
          });
        });
      }
    },
  };
}
