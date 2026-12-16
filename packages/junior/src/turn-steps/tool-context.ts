import { loadForkPromptLocation } from "@/threads/fork-prompt";
import type { Destination, Location, Source } from "@sentry/junior-plugin-api";
import type { AgentSandbox } from "@/chat/agent/sandbox";
import {
  canMessageAgents,
  canStartChildAgents,
  resolveToolRuntimeRoute,
} from "@/chat/agent/tools";
import type { MessageAgent, SpawnAgent } from "@/chat/agent/types";
import { bindMessageAgent } from "@/chat/child-agents/message";
import { bindSpawnAgent } from "@/chat/child-agents/spawn";
import { resolveThreadPrivacy } from "@/chat/thread-privacy";
import {
  answersInThread,
  isPersonSource,
  LISTED_TURN_TOOLS,
  type TurnBehavior,
} from "@/threads/kind-behavior";
import { credentialAuditSource } from "@/chat/credentials/audit";
import { createPluginEgress } from "@/chat/egress/plugin";
import { watchCreatorFor } from "@/chat/events/watch-creator";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import { readThreadSpace } from "@/spaces/configuration";
import type { LocationConfigurationService } from "@/chat/configuration/types";
import { getLocationConfigurationService } from "@/chat/runtime/thread-state";
import type { SandboxEgressSignalTransport } from "@/chat/sandbox/egress/signals";
import type { SandboxEgressTracePropagationConfig } from "@/chat/sandbox/egress/tracing";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { ToolRuntimeContext } from "@/chat/tool-support/types";
import type { ClaimedTurn } from "@/core/turn/state";
import { throwAuthRequired } from "./auth-signal";
import {
  compat__coreChildInbox,
  compat__messageOnTargetEngine,
  compat__spawnOnTargetEngine,
} from "./compat__agent-intake";
import { appendCoreAgentInput } from "./ingress";
import { inputProvenance, type TurnRequester } from "./requester";
import {
  readTurnDestination,
  requestText,
  resolveTurnConfiguration,
  type TurnContextDeps,
} from "./turn-context";
import { openSlackActionToken } from "@/chat/slack/action-token";
import { readTurnThread } from "./turn-behavior";

const NO_WORK_QUEUE: ThreadWorkQueue = {
  send: async () => {
    throw new Error("Core Turns have no conversation work queue");
  },
};

export type TurnToolDeps = TurnContextDeps & {
  compat__mainWorkQueue: ThreadWorkQueue;
  sandboxTracePropagation?: SandboxEgressTracePropagationConfig | undefined;
  sandboxEgressSignals?: SandboxEgressSignalTransport | undefined;
};

export type TurnPlace = {
  destination: Destination;
  location: Location | undefined;
  locationConfiguration: LocationConfigurationService | undefined;
};

const CONFIGURED_SOURCES: ReadonlySet<Source["kind"]> = new Set([
  "slack",
  "scheduled_automation",
  "event_automation",
  "plugin_dispatch",
]);

export async function readTurnPlace(
  deps: Pick<TurnToolDeps, "app" | "executor">,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  source: Source,
): Promise<TurnPlace> {
  const { destination, location } = await readTurnDestination(deps, turn);
  return {
    destination,
    location,
    locationConfiguration:
      destination.platform === "slack" && CONFIGURED_SOURCES.has(source.kind)
        ? getLocationConfigurationService(deps.app, destination)
        : undefined,
  };
}

export async function buildTurnToolContext(
  deps: TurnToolDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  { inputs, requester, credentialContext, watch }: TurnRequester,
  sandbox: Pick<
    AgentSandbox,
    "runActorCommand" | "workspace" | "sandboxRef" | "switchWorkspace"
  >,
  { destination, location, locationConfiguration }: TurnPlace,
  supportsImageInput: () => boolean,
): Promise<{
  context: ToolRuntimeContext;
  behavior: TurnBehavior;
}> {
  const threadRead = readTurnThread(deps, turn, requester);
  const [conversation, space, configuration, forkPromptLocation] =
    await Promise.all([
      threadRead,
      readThreadSpace(deps.app, turn.conversationId),
      resolveTurnConfiguration(deps.app, turn.conversationId, destination),
      threadRead.then(({ behavior }) =>
        loadForkPromptLocation(
          deps.executor,
          turn.conversationId,
          behavior.promptMode,
        ),
      ),
    ]);
  const { behavior } = conversation;
  const { actor, authorIsBot } = requester.payload;
  const context: ToolRuntimeContext = {
    app: deps.app,
    conversationWorkQueue: NO_WORK_QUEUE,
    conversationId: turn.conversationId,
    watchCreator: watchCreatorFor({
      actor,
      ...(requester.source.kind === "parent_message" ||
      requester.payload.agentUpdate
        ? { provenance: inputProvenance(requester) }
        : undefined),
      watch,
    }),
    turnId: turn.turnId,
    ...(isPersonSource(requester.source)
      ? { requesterMessageId: requester.messageId }
      : undefined),
    parentConversationId: conversation.parentConversationId,
    ...(location ? { location, locationId: location.id } : undefined),
    conversationPrivacy: resolveThreadPrivacy({
      visibility: conversation.visibility,
    }),
    spaceId: space?.id,
    forkPromptLocation,
    ...(locationConfiguration ? { locationConfiguration } : undefined),
    userText: requestText(inputs),
    configuration,
    egress: createPluginEgress(deps.app, {
      credentialAuditSource: credentialAuditSource(requester.source),
      credentialContext,
      pluginAuth: {
        handleAuthRequired: async (signal) => throwAuthRequired(signal),
      },
    }),
    runActorCommand: sandbox.runActorCommand,
    workspace: sandbox.workspace,
    attachmentStorage: deps.attachmentStorage,
    supportsImageInput,
    workspaces: {
      activeWorkspaceId: () => sandbox.sandboxRef()?.workspaceId,
      switch: sandbox.switchWorkspace,
    },
    ...(authorIsBot ? { actorIsApp: true } : undefined),
    resolveActorIdentity: async () =>
      requester.actorIdentityId
        ? readIdentityByIdFromSql(
            deps.app,
            deps.executor.db(),
            requester.actorIdentityId,
          )
        : undefined,
    lead: behavior.promptMode === "lead",
    turnTools: {
      ...behavior.tools,
      ...(postsNothing(requester) ? { reply: false } : undefined),
      ...(answersInThread(requester.source.kind)
        ? { postsToLocation: false }
        : undefined),
    },
    listedTools: LISTED_TURN_TOOLS,
    ...agentToolsFor(deps, turn, requester, credentialContext, behavior),
    ...resolveToolRuntimeRoute({
      actor,
      run: {
        destination,
        toolChannelId:
          destination.platform === "slack" ? destination.channelId : undefined,
        source: requester.source,
        slackActionToken: requesterSlackActionToken(deps, turn, requester),
      },
    }),
  };
  return { context, behavior };
}

function postsNothing({ payload, source }: TurnRequester["requester"]) {
  return payload.answerDestinations?.length === 0 && source.kind !== "event";
}

function requesterSlackActionToken(
  deps: TurnContextDeps,
  turn: Pick<ClaimedTurn, "conversationId">,
  requester: TurnRequester["requester"],
) {
  const sealed = requester.payload.turnScoped?.slackActionToken;
  return sealed
    ? openSlackActionToken(
        deps.app,
        {
          conversationId: turn.conversationId,
          inboundMessageId: requester.idempotencyKey,
        },
        sealed,
      )
    : undefined;
}

function agentToolsFor(
  deps: TurnToolDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  requester: TurnRequester["requester"],
  credentialContext: TurnRequester["credentialContext"],
  behavior: TurnBehavior,
): { messageAgent?: MessageAgent; spawnAgent?: SpawnAgent } {
  const { agents } = behavior.tools;
  const { maxAgentDepth } = deps.app.config.bot;
  const run = {
    actor: requester.payload.actor,
    actorIdentityId: requester.actorIdentityId ?? undefined,
    conversationId: turn.conversationId,
    credentialContext,
    turnId: turn.turnId,
  };
  const turnInbox = compat__coreChildInbox(deps.app);
  const queue = deps.compat__mainWorkQueue;
  const spawn = canStartChildAgents(agents, maxAgentDepth)
    ? compat__spawnOnTargetEngine(deps.app, turn.conversationId, {
        core: bindSpawnAgent(deps.app, run, { maxAgentDepth, turnInbox }),
        main: bindSpawnAgent(deps.app, run, { maxAgentDepth, queue }),
      })
    : undefined;
  const messageAgent = canMessageAgents(agents, maxAgentDepth)
    ? compat__messageOnTargetEngine(deps.app, turn.conversationId, {
        core: bindMessageAgent(deps.app, run, {
          agentInbox: async (message, childActor) =>
            await appendCoreAgentInput(deps.app, message, {
              childActor,
              senderTurnId: turn.turnId,
            }),
          queue: NO_WORK_QUEUE,
          turnInbox,
        }),
        main: bindMessageAgent(deps.app, run, { queue }),
      })
    : undefined;
  return {
    ...(messageAgent ? { messageAgent } : undefined),
    ...(spawn ? { spawnAgent: spawn } : undefined),
  };
}
