// The one place where a core Turn builds main's `ToolRuntimeContext`, the
// facts that main's tools and plugin tools read: the Conversation, where the
// Turn acts and for whom, the Turn's tools, the requester's credential
// egress, and the sandbox. Egress that needs a sign-in stops the call with
// main's `auth_required` signal, for the auth gate.
import type { AgentSandbox } from "@/chat/agent/sandbox";
import {
  canStartChildAgents,
  resolveToolRuntimeRoute,
} from "@/chat/agent/tools";
import type { SpawnAgent } from "@/chat/agent/types";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import { resolveConversationPrivacy } from "@/chat/conversation-privacy";
import {
  promptModeTurnTools,
  type TurnBehavior,
} from "@/chat/conversations/kind-behavior";
import { credentialAuditSource } from "@/chat/credentials/audit";
import { createPluginEgress } from "@/chat/egress/plugin";
import { watchCreatorFor } from "@/chat/events/watch-creator";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import { readConversationSpace } from "@/chat/spaces/configuration";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type { EngineContext } from "@/core/engine-context";
import type { ClaimedTurn } from "@/core/turn/state";
import { throwAuthRequired } from "./auth-signal";
import { wakeCoreParentMessage, writeCoreParentMessage } from "./ingress";
import type { TurnRequester } from "./requester";
import {
  readTurnDestination,
  requestText,
  type TurnContextDeps,
} from "./turn-context";
import { readTurnConversation } from "./turn-behavior";

/** What a core Turn's tools read, and the queue that wakes its children. */
export type TurnToolDeps = TurnContextDeps & Pick<EngineContext, "queue">;

/**
 * Builds main's tool context of one step of a core Turn, for its requester,
 * and gives the behavior that main gives the Turn. It binds starting a child
 * agent as main does, for the requester's Actor and credentials.
 */
export async function buildTurnToolContext(
  deps: TurnToolDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  { inputs, requester, credentialContext, watch }: TurnRequester,
  sandbox: Pick<AgentSandbox, "workspace" | "sandboxRef" | "switchWorkspace">,
): Promise<{ context: ToolRuntimeContext; behavior: TurnBehavior }> {
  const [{ destination, location }, conversation, space] = await Promise.all([
    readTurnDestination(deps, turn),
    readTurnConversation(deps, turn, requester),
    readConversationSpace(turn.conversationId),
  ]);
  const { behavior } = conversation;
  const { actor, authorIsBot } = requester.payload;
  const context: ToolRuntimeContext = {
    app: deps.app,
    conversationId: turn.conversationId,
    // Core inputs carry no brief provenance yet.
    watchCreator: watchCreatorFor({ actor, watch }),
    turnId: turn.turnId,
    parentConversationId: conversation.parentConversationId,
    ...(location ? { location, locationId: location.id } : undefined),
    conversationPrivacy: resolveConversationPrivacy({
      visibility: conversation.visibility,
    }),
    spaceId: space?.id,
    userText: requestText(inputs),
    egress: createPluginEgress({
      credentialAuditSource: credentialAuditSource(requester.source),
      credentialContext,
      pluginAuth: {
        handleAuthRequired: async (signal) => throwAuthRequired(signal),
      },
    }),
    workspace: sandbox.workspace,
    workspaces: {
      activeWorkspaceId: () => sandbox.sandboxRef()?.workspaceId,
      switch: sandbox.switchWorkspace,
    },
    ...(authorIsBot ? { actorIsApp: true } : undefined),
    resolveActorIdentity: () =>
      readIdentityByIdFromSql(deps.executor.db(), requester.actorIdentityId),
    turnTools: behavior.tools,
    listedTools: promptModeTurnTools(behavior.promptMode),
    ...(canStartChildAgents(
      behavior.tools.agents,
      deps.app.config.bot.maxAgentDepth,
    )
      ? spawnAgentFor(deps, turn, requester, credentialContext)
      : undefined),
    ...resolveToolRuntimeRoute({
      actor,
      run: { destination, source: requester.source },
    }),
  };
  return { context, behavior };
}

// As main, a child's task goes to its inbox under the parent lock, and the
// child wakes after the lock commits.
function spawnAgentFor(
  deps: TurnToolDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  requester: TurnRequester["requester"],
  credentialContext: TurnRequester["credentialContext"],
): { spawnAgent: SpawnAgent } | undefined {
  const spawn = bindSpawnAgent(
    {
      actor: requester.payload.actor,
      conversationId: turn.conversationId,
      credentialContext,
      turnId: turn.turnId,
    },
    {
      maxAgentDepth: deps.app.config.bot.maxAgentDepth,
      turnInbox: {
        write: async (message) => await writeCoreParentMessage(deps, message),
        wake: async (message) => await wakeCoreParentMessage(deps, message),
      },
    },
  );
  if (!spawn) return undefined;
  return {
    spawnAgent: async (input, call) => {
      // A fork child's first Turn copies no history on core yet.
      if (input.fork) {
        throw new ToolInputError("Forking a child agent is not available yet.");
      }
      return await spawn(input, call);
    },
  };
}
