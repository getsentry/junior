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
import {
  getMcpAwareTelemetryMessage,
  getMcpProviderErrorAttributes,
  McpServiceAccountRequiredError,
} from "@/chat/mcp/errors";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import type { PluginHookRunner } from "@/chat/plugins/hooks/runner";
import type { ThreadPrivacy } from "@/chat/thread-privacy";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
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
import { compat__staleMcpSignInProvider } from "./compat__stale-mcp-sign-in";
import { providersAwaitingSignIn, type McpSignIn } from "./mcp-sign-in";
import type { TurnRequester } from "./requester";
import { requestText, type TurnContextDeps } from "./turn-context";

export type TurnMcp = {
  manager: McpToolManager;
  restore(): Promise<ActiveMcpCatalogSummary[]>;
  restoreSignIn(): string | undefined;
  pendingSignIn(
    provider: string,
  ): { pause: McpAuthorizationPauseError; waiter: SignInWaiter } | undefined;
  close(): Promise<void>;
};

export function openTurnMcp(
  deps: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  { inputs, requester, credentialContext }: TurnRequester,
  {
    pluginHooks,
    conversationPrivacy,
    signIn,
  }: {
    pluginHooks: Pick<PluginHookRunner, "beforeMcpTool" | "afterMcpTool">;
    conversationPrivacy: ThreadPrivacy | undefined;
    signIn: McpSignIn | undefined;
  },
): TurnMcp {
  const { app } = deps;
  const { conversationId } = turn;
  const credentialSubjectId = credentialUserSubjectId(credentialContext);
  const mcpAuth = createMcpAuthOrchestration(app, {
    abortAgent: () => {},
    conversationId,
    sessionId: turn.turnId,
    actorId: credentialSubjectId,
    source: requester.source,
    userMessage: requestText(inputs),
    getConfiguration: () => ({}),
    interactiveAuthEnabled: signIn !== undefined,
    ...signIn?.input,
  });
  let restoreSignIn: string | undefined;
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
      pluginHooks.beforeMcpTool({ ...input, conversationId }),
    onToolSuccess: (input) =>
      pluginHooks.afterMcpTool({ ...input, conversationId }),
  });
  const recordConnected = async (provider: string) => {
    if (!credentialSubjectId) return;
    await recordMcpProviderConnected(app, {
      conversationId,
      provider,
      credentialSubjectId,
    });
  };
  return {
    manager,
    async restore() {
      const connected = credentialSubjectId
        ? await loadConnectedMcpProviders(app, {
            conversationId,
            credentialSubjectId,
          })
        : [];
      const [awaiting, stale] = connected.length
        ? await Promise.all([
            providersAwaitingSignIn(deps, turn),
            compat__staleMcpSignInProvider(deps, turn, inputs),
          ])
        : [new Set<string>(), undefined];
      /* oxlint-disable no-await-in-loop -- Main restores providers in order. */
      for (const provider of connected) {
        if (awaiting.has(provider) || provider === stale) continue;
        try {
          if (await manager.activateProvider(provider)) {
            await recordConnected(provider);
          }
        } catch (error) {
          if (
            !(error instanceof McpServiceAccountRequiredError) &&
            !(error instanceof AuthorizationFlowDisabledError)
          ) {
            throw error;
          }
        }
        if (mcpAuth.getPendingPause()) {
          restoreSignIn = provider;
          break;
        }
      }
      /* oxlint-enable no-await-in-loop */
      return toActiveMcpCatalogSummaries(manager.getActiveToolCatalog());
    },
    restoreSignIn: () => restoreSignIn,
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
              conversationPrivacy,
            ),
          });
        });
      }
    },
  };
}
