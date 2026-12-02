// The one place where a core Turn builds main's `ToolRuntimeContext`, the
// facts that main's tools and plugin tools read: the Conversation, where the
// Turn acts and for whom, the Turn's tools, the requester's credential
// egress, and the sandbox. Egress that needs a sign-in stops the call with
// main's `auth_required` signal, for the auth gate.
import type { AgentSandbox } from "@/chat/agent/sandbox";
import { resolveToolRuntimeRoute } from "@/chat/agent/tools";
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
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type { ClaimedTurn } from "@/core/turn/state";
import { throwAuthRequired } from "./auth-signal";
import type { TurnRequester } from "./requester";
import {
  readTurnDestination,
  requestText,
  type TurnContextDeps,
} from "./turn-context";
import { readTurnConversation } from "./turn-behavior";

// On the core Turn engine, main's mailbox writes append core inputs and send
// nothing on a work queue. Main's Inbox item tools still take one, so core
// passes this one, which fails if anything sends on it.
const NO_WORK_QUEUE: ConversationWorkQueue = {
  send: async () => {
    throw new Error("Core Turns have no conversation work queue");
  },
};

/**
 * Builds main's tool context of one step of a core Turn, for its requester,
 * and gives the behavior that main gives the Turn. Core Turns have no child
 * agent tools yet, so it binds none.
 */
export async function buildTurnToolContext(
  deps: TurnContextDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  { inputs, requester, credentialContext, watch }: TurnRequester,
  sandbox: Pick<AgentSandbox, "workspace" | "sandboxRef" | "switchWorkspace">,
): Promise<{ context: ToolRuntimeContext; behavior: TurnBehavior }> {
  const [{ destination, location }, conversation, space] = await Promise.all([
    readTurnDestination(deps, turn),
    readTurnConversation(deps, turn, requester),
    readConversationSpace(deps.app, turn.conversationId),
  ]);
  const { behavior } = conversation;
  const { actor, authorIsBot } = requester.payload;
  const context: ToolRuntimeContext = {
    app: deps.app,
    conversationWorkQueue: NO_WORK_QUEUE,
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
    egress: createPluginEgress(deps.app, {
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
      readIdentityByIdFromSql(
        deps.app,
        deps.executor.db(),
        requester.actorIdentityId,
      ),
    turnTools: behavior.tools,
    listedTools: promptModeTurnTools(behavior.promptMode),
    ...resolveToolRuntimeRoute({
      actor,
      run: { destination, source: requester.source },
    }),
  };
  return { context, behavior };
}
