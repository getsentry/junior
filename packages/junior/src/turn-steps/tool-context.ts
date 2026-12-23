import { loadForkPromptLocation } from "@/threads/fork-prompt";
import type { Destination, Location, Source } from "@sentry/junior-plugin-api";
import type { AgentSandbox } from "@/chat/agent/sandbox";
import {
  canMessageAgents,
  canStartChildAgents,
  resolveToolRuntimeRoute,
} from "@/chat/agent/tools";
import type { MessageAgent } from "@/chat/tool-support/agent-tools";
import type { SpawnAgent } from "@/chat/tool-support/agent-tools";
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
import type {
  CreateTools,
  ToolRuntimeContext,
} from "@/chat/tool-support/types";
import type { ClaimedTurn } from "@/core/turn/state";
import type { SignInDeps } from "./auth-gate";
import { throwAuthRequired } from "./auth-signal";
import { appendCoreAgentInput, coreTurnInbox } from "./ingress";
import { inputProvenance, type TurnRequester } from "./requester";
import {
  readTurnDestination,
  requestText,
  resolveTurnConfiguration,
  type TurnContextDeps,
} from "./turn-context";
import { openSlackActionToken } from "@/chat/slack/action-token";
import { readTurnThread } from "./turn-behavior";

export type TurnToolDeps = SignInDeps & {
  createTools: CreateTools;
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
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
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
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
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
      readThreadSpace(deps.app, turn.threadId),
      resolveTurnConfiguration(deps.app, turn.threadId, destination),
      threadRead.then(({ behavior }) =>
        loadForkPromptLocation(
          deps.executor,
          turn.threadId,
          behavior.promptMode,
        ),
      ),
    ]);
  const { behavior } = conversation;
  const { actor, authorIsBot } = requester.payload;
  const context: ToolRuntimeContext = {
    app: deps.app,
    threadId: turn.threadId,
    requesterIdentityId: requester.requesterIdentityId,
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
    parentThreadId: conversation.parentThreadId,
    ...(location ? { location, locationId: location.id } : undefined),
    threadPrivacy: resolveThreadPrivacy({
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
  turn: Pick<ClaimedTurn, "threadId">,
  requester: TurnRequester["requester"],
) {
  const sealed = requester.payload.turnScoped?.slackActionToken;
  return sealed
    ? openSlackActionToken(
        deps.app,
        {
          threadId: turn.threadId,
          inboundMessageId: requester.idempotencyKey,
        },
        sealed,
      )
    : undefined;
}

function agentToolsFor(
  deps: TurnToolDeps,
  turn: Pick<ClaimedTurn, "turnId" | "threadId">,
  requester: TurnRequester["requester"],
  credentialContext: TurnRequester["credentialContext"],
  behavior: TurnBehavior,
): { messageAgent?: MessageAgent; spawnAgent?: SpawnAgent } {
  const { agents } = behavior.tools;
  const { maxAgentDepth } = deps.app.config.bot;
  const run = {
    actor: requester.payload.actor,
    actorIdentityId: requester.actorIdentityId ?? undefined,
    requesterIdentityId: requester.requesterIdentityId,
    threadId: turn.threadId,
    credentialContext,
    turnId: turn.turnId,
  };
  const turnInbox = coreTurnInbox(deps.app);
  const spawn = canStartChildAgents(agents, maxAgentDepth)
    ? bindSpawnAgent(deps.app, run, { maxAgentDepth, turnInbox })
    : undefined;
  const messageAgent = canMessageAgents(agents, maxAgentDepth)
    ? bindMessageAgent(deps.app, run, {
        agentInbox: async (message, childActor) =>
          await appendCoreAgentInput(deps.app, message, {
            childActor,
            senderTurnId: turn.turnId,
          }),
        turnInbox,
      })
    : undefined;
  return {
    ...(messageAgent ? { messageAgent } : undefined),
    ...(spawn ? { spawnAgent: spawn } : undefined),
  };
}
