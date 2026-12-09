// The one place where a core Turn builds main's `ToolRuntimeContext`, the
// facts that main's tools and plugin tools read: the Conversation, where the
// Turn acts and for whom, the Turn's tools, the requester's credential
// egress, and the sandbox. Egress that needs a sign-in stops the call with
// main's `auth_required` signal, for the auth gate.
import { loadForkPromptLocation } from "@/conversations/fork-prompt";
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
import { resolveConversationPrivacy } from "@/chat/conversation-privacy";
import {
  promptModeTurnTools,
  type TurnBehavior,
} from "@/conversations/kind-behavior";
import { credentialAuditSource } from "@/chat/credentials/audit";
import { createPluginEgress } from "@/chat/egress/plugin";
import { watchCreatorFor } from "@/chat/events/watch-creator";
import { readIdentityByIdFromSql } from "@/chat/plugins/viewer";
import { readConversationSpace } from "@/spaces/configuration";
import type { LocationConfigurationService } from "@/chat/configuration/types";
import { getLocationConfigurationService } from "@/chat/runtime/thread-state";
import type { SandboxEgressSignalTransport } from "@/chat/sandbox/egress/signals";
import type { SandboxEgressTracePropagationConfig } from "@/chat/sandbox/egress/tracing";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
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
import { readTurnConversation } from "./turn-behavior";

// On the core Turn engine, main's mailbox writes append core inputs and send
// nothing on a work queue. Main's Inbox item tools and messageAgent still
// take one, so core passes this one, which fails if anything sends on it.
const NO_WORK_QUEUE: ConversationWorkQueue = {
  send: async () => {
    throw new Error("Core Turns have no conversation work queue");
  },
};

/** What a core Turn's tools read: the Turn context, and main's work queue. */
export type TurnToolDeps = TurnContextDeps & {
  /** Compat: main's queue, which wakes main for the agent inputs it takes. */
  compat__mainWorkQueue: ConversationWorkQueue;
  /** The domains whose sandbox egress carries trace headers, as on main. */
  sandboxTracePropagation?: SandboxEgressTracePropagationConfig | undefined;
  /** Where the local CLI reads sandbox egress signals, as main's CLI does. */
  sandboxEgressSignals?: SandboxEgressSignalTransport | undefined;
};

/**
 * Where a step's Turn acts: its Destination, its Conversation's Location,
 * and the configuration of a Slack Destination's channel or DM.
 */
export type TurnPlace = {
  destination: Destination;
  location: Location | undefined;
  locationConfiguration: LocationConfigurationService | undefined;
  /** False when the Turn answers only in the Conversation history. */
  delivers: boolean;
};

// Main reads a Slack channel's configuration only in the Turns that its Slack
// and dispatch runners run. Its web and mailbox Turns, such as a web message
// in a Slack Conversation, an Event, or a person's Turn in a Thread, have
// none.
const CONFIGURED_SOURCES: ReadonlySet<Source["kind"]> = new Set([
  "slack",
  "scheduled_automation",
  "event_automation",
  "plugin_dispatch",
]);

/**
 * Reads where a step's Turn acts, for its requester's Source, before its
 * sandbox and tools exist.
 */
export async function readTurnPlace(
  deps: Pick<TurnToolDeps, "app" | "executor">,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  source: Source,
): Promise<TurnPlace> {
  const { destination, location, delivers } = await readTurnDestination(
    deps,
    turn,
  );
  return {
    destination,
    location,
    delivers,
    locationConfiguration:
      destination.platform === "slack" && CONFIGURED_SOURCES.has(source.kind)
        ? getLocationConfigurationService(deps.app, destination)
        : undefined,
  };
}

/**
 * Builds main's tool context of one step of a core Turn, for its requester,
 * with the behavior that main gives the Turn and the Turn's Destination. It
 * binds starting and messaging agents as main does, for the requester's Actor
 * and credentials.
 */
export async function buildTurnToolContext(
  deps: TurnToolDeps,
  turn: Pick<ClaimedTurn, "turnId" | "conversationId">,
  { inputs, requester, credentialContext, watch }: TurnRequester,
  sandbox: Pick<AgentSandbox, "workspace" | "sandboxRef" | "switchWorkspace">,
  { destination, location, locationConfiguration, delivers }: TurnPlace,
  supportsImageInput: () => boolean,
): Promise<{
  context: ToolRuntimeContext;
  behavior: TurnBehavior;
}> {
  const conversationRead = readTurnConversation(deps, turn, requester);
  const [conversation, space, configuration, forkPromptLocation] =
    await Promise.all([
      conversationRead,
      readConversationSpace(deps.app, turn.conversationId),
      resolveTurnConfiguration(deps.app, turn.conversationId, destination),
      conversationRead.then(({ behavior }) =>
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
    // As main, only an agent's text has provenance: a Watch set from a
    // parent's brief is marked `brief`, and one that a child's result sets
    // has no creator. Other input gives the Watch its person Actor.
    watchCreator: watchCreatorFor({
      actor,
      ...(requester.source.kind === "parent_message" ||
      requester.payload.agentUpdate
        ? { provenance: inputProvenance(requester) }
        : undefined),
      watch,
    }),
    turnId: turn.turnId,
    parentConversationId: conversation.parentConversationId,
    ...(location ? { location, locationId: location.id } : undefined),
    conversationPrivacy: resolveConversationPrivacy({
      visibility: conversation.visibility,
    }),
    spaceId: space?.id,
    forkPromptLocation,
    ...(locationConfiguration ? { locationConfiguration } : undefined),
    userText: requestText(inputs),
    // As on main, tools read the Turn's configuration here, and
    // `setConfiguration` keeps it current.
    configuration,
    egress: createPluginEgress(deps.app, {
      credentialAuditSource: credentialAuditSource(requester.source),
      credentialContext,
      pluginAuth: {
        handleAuthRequired: async (signal) => throwAuthRequired(signal),
      },
    }),
    workspace: sandbox.workspace,
    attachmentStorage: deps.attachmentStorage,
    supportsImageInput,
    workspaces: {
      activeWorkspaceId: () => sandbox.sandboxRef()?.workspaceId,
      switch: sandbox.switchWorkspace,
    },
    ...(authorIsBot ? { actorIsApp: true } : undefined),
    // An author with no Identity finds none, as on main.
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
      // A Turn that answers only in the Conversation keeps its files there
      // too, even when the Conversation has a Slack Location.
      ...(delivers ? undefined : { postsToLocation: false }),
    },
    listedTools: promptModeTurnTools(behavior.promptMode),
    ...agentToolsFor(deps, turn, requester, credentialContext, behavior),
    // As on main, tools and plugins get a Slack Destination's channel, with
    // no thread (`chat/providers/slack/turn.ts:1055`).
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

// As main, an Automation run with no outcomes posts nothing, so it cannot
// send a `reply` (chat/agent/tools.ts:862-865). An Event's empty list means
// only that its Conversation has no Location.
function postsNothing({ payload, source }: TurnRequester["requester"]) {
  return payload.answerDestinations?.length === 0 && source.kind !== "event";
}

// As main's Slack Turn, the requester's Slack message gives the search
// token. Only a step of the Turn that holds the input opens it.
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

// As main, a child's task or message goes to its inbox under the parent
// lock, and the child wakes after the lock commits. A message to the parent
// or to a top-level agent reaches the target's inbox at once, as on main.
// Compat: while the target's engine is main, each goes to main's mailbox.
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
