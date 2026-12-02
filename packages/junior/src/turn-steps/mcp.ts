// The MCP providers of one step of a core Turn: main's `McpToolManager` and
// auth, which restore the providers that the requester connected earlier and
// record the ones that the step connects. Core Turns cannot ask a person to
// sign in yet, so a provider that needs it fails with main's error for a Turn
// that cannot start an authorization flow.
import type { AppContext } from "@/app/context-types";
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
import { createMcpAuthOrchestration } from "@/chat/services/mcp-auth-orchestration";
import {
  toActiveMcpCatalogSummaries,
  type ActiveMcpCatalogSummary,
} from "@/chat/tool-support/skill/mcp-tool-summary";
import type { ClaimedTurn } from "@/core/turn/state";
import type { TurnRequester } from "./requester";
import { requestText } from "./turn-context";

/** The MCP providers of one step. */
export type TurnMcp = {
  manager: McpToolManager;
  /**
   * Activates the providers that the requester connected earlier, as main
   * does at Turn start, and returns the active catalogs for the prompt.
   */
  restore(): Promise<ActiveMcpCatalogSummary[]>;
  /** Records the providers that the step connected, then closes them. */
  close(): Promise<void>;
};

/** Opens main's MCP providers for one step of `turn`, for its requester. */
export function openTurnMcp(
  app: AppContext,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  { inputs, requester, credentialContext }: TurnRequester,
  {
    pluginHooks,
    conversationPrivacy,
  }: {
    pluginHooks: Pick<PluginHookRunner, "beforeMcpTool" | "afterMcpTool">;
    conversationPrivacy: ConversationPrivacy | undefined;
  },
): TurnMcp {
  const { conversationId } = turn;
  const credentialSubjectId = credentialUserSubjectId(credentialContext);
  const mcpAuth = createMcpAuthOrchestration(app, {
    // Only a sign-in pause aborts main's agent, and core asks for none yet.
    abortAgent: () => {},
    conversationId,
    sessionId: turn.turnId,
    actorId: credentialSubjectId,
    source: requester.source,
    userMessage: requestText(inputs),
    getConfiguration: () => ({}),
    interactiveAuthEnabled: false,
  });
  const manager = new McpToolManager(app, app.catalog.getMcpProviders(), {
    registrations: app.plugins,
    auditAttributes: credentialAuditAttributes(
      credentialAuditSource(requester.source),
    ),
    authProviderFactory: mcpAuth.authProviderFactory,
    serviceAccountProviderFactory: mcpAuth.serviceAccountProviderFactory,
    onAuthorizationRequired: (provider, _error, context) =>
      mcpAuth.onAuthorizationRequired(provider, context),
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
      /* oxlint-disable no-await-in-loop -- Main restores providers in order. */
      for (const provider of connected) {
        try {
          if (await manager.activateProvider(provider)) {
            await recordConnected(provider);
          }
        } catch (error) {
          // As on main, a provider that lost its service account stays off,
          // and so does one that needs a sign-in that core cannot ask for.
          if (
            !(error instanceof McpServiceAccountRequiredError) &&
            !(error instanceof AuthorizationFlowDisabledError)
          ) {
            throw error;
          }
        }
      }
      /* oxlint-enable no-await-in-loop */
      return toActiveMcpCatalogSummaries(manager.getActiveToolCatalog());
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
