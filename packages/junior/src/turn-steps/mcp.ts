// The MCP providers of one step of a core Turn: main's `McpToolManager` and
// auth, which restore the providers that the requester connected earlier and
// record the ones that the step connects. A person's Turn that can wait gets
// main's sign-in link for a provider that needs one (`mcp-sign-in.ts`). Any
// other Turn fails with main's error for a Turn that cannot start that flow.
import {
  loadConnectedMcpProviders,
  recordMcpProviderConnected,
} from "@/chat/conversations/projection";
import {
  credentialAuditAttributes,
  credentialAuditSource,
} from "@/chat/credentials/audit";
import { credentialUserSubjectId } from "@/chat/credentials/context";
import { mapBounded } from "@/chat/fan-out";
import { logWarn } from "@/chat/logging";
import {
  getMcpAwareTelemetryMessage,
  getMcpProviderErrorAttributes,
  McpServiceAccountRequiredError,
} from "@/chat/mcp/errors";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import type { PluginHookRunner } from "@/chat/plugins/hooks/runner";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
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

/** The MCP providers of one step. */
export type TurnMcp = {
  manager: McpToolManager;
  /**
   * Activates the providers that the requester connected earlier, as main
   * does at Turn start, and returns the active catalogs for the prompt.
   */
  restore(): Promise<ActiveMcpCatalogSummary[]>;
  /**
   * The provider that restore asked the person to sign in to, which the
   * step must wait for before its model request, as main pauses before its
   * prompt.
   */
  restoreSignIn(): string | undefined;
  /**
   * The sign-in that the step asked the person for, if a call to `provider`
   * asked for it or found it pending.
   */
  pendingSignIn(
    provider: string,
  ): { pause: McpAuthorizationPauseError; waiter: SignInWaiter } | undefined;
  /** Records the providers that the step connected, then closes them. */
  close(): Promise<void>;
};

/** Opens main's MCP providers for one step of `turn`, for its requester. */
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
    conversationPrivacy: ConversationPrivacy | undefined;
    signIn: McpSignIn | undefined;
  },
): TurnMcp {
  const { app } = deps;
  const { conversationId } = turn;
  const credentialSubjectId = credentialUserSubjectId(credentialContext);
  const mcpAuth = createMcpAuthOrchestration(app, {
    // The call that asked for a sign-in waits from its result instead.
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
  // Only durable when the connection has an owner, as on main: restore reads
  // the connections of this credential subject only.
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
          // As on main, a provider that lost its service account stays off.
          // So does one that needs a sign-in, in a Turn that cannot wait.
          if (
            !(error instanceof McpServiceAccountRequiredError) &&
            !(error instanceof AuthorizationFlowDisabledError)
          ) {
            throw error;
          }
        }
        // Main stops at the first provider that needs a sign-in.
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
