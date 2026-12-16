import type { MessageAttachment } from "@/chat/attachments/input";
import type { TurnWatch } from "@/chat/events/watch-creator";
import type { SwitchSandbox } from "@/workspaces/pending-switch";
import type { AgentTools } from "@/threads/kind-behavior";
import type {
  Destination,
  ReplyAttribution,
  Source,
  SystemActor,
  TaskOutcome,
} from "@sentry/junior-plugin-api";
import type { Location } from "@/threads/location";
import type { ThreadKind } from "@/threads/store";
import type { LocationConfigurationService } from "@/chat/configuration/types";
import type { CredentialContext } from "@/chat/credentials/context";
import type { PiMessage } from "@/core/model/pi-messages";
import type { Actor } from "@/chat/actor";
import type { SandboxRef } from "@/chat/sandbox/ref";
import type { SandboxEgressTracePropagationConfig } from "@/chat/sandbox/egress/tracing";
import type { SandboxEgressSignalTransport } from "@/chat/sandbox/egress/signals";
import type { OAuthAuthorization } from "@/chat/oauth-authorization";
import type { SlackChannelContext } from "@/chat/slack/channel-context";
import type { ThreadPendingAuthState } from "@/chat/state/thread";
import type { ThreadMessageProvenance } from "@/threads/provenance";
import type { AgentTurnSurface } from "@/chat/task-execution/checkpoint";
import type { ToolExecutionReport } from "@/chat/tool-support/tool-execution-report";
import type { SlackActionToken } from "@/chat/slack/action-token";
import type { TurnReasoningLevel } from "@/chat/reasoning-level";
import type { AgentType } from "@/chat/child-agents/agent-types";
import type { ChildAgentKind } from "@/chat/child-agents/types";
import type {
  ImageGenerateToolDeps,
  ViewImageToolDeps,
  WebFetchToolDeps,
  WebSearchToolDeps,
} from "@/chat/tool-support/types";
import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import type { BackgroundCompactionQueue } from "@/chat/services/background-compaction-queue";

export type AgentAttachment = {
  attachmentId?: string;
  data?: Buffer;
  mediaType: string;
  filename?: string;
  promptText?: string;
};

export type AgentInstructionActor = {
  authorId?: string;
  authorName?: string;
  /*
   * TODO(dcramer): Use a provider-neutral message id after prompt attributes no
   * longer require the Slack timestamp.
   */
  slackTs?: string;
};

export type AgentSteeringMessage = {
  actor?: AgentInstructionActor | undefined;
  kind?: AgentInstructionInput["kind"];
  provenance: ThreadMessageProvenance;
  omittedImageAttachmentCount?: number;
  text: string;
  timestampMs?: number;
  attachments?: AgentAttachment[];
  storedAttachments?: readonly MessageAttachment[];
};

export type SpawnAgentInput = {
  agentType?: AgentType;
  fork?: boolean;
  kind?: ChildAgentKind;
  name?: string;
  reasoningLevel?: TurnReasoningLevel;
  task: string;
  title?: string;
};

export type SpawnAgentResult = {
  childConversationId: string;
};

export type SpawnAgent = (
  input: SpawnAgentInput,
  options: { signal?: AbortSignal; toolCallId: string },
) => Promise<SpawnAgentResult>;

export type MessageAgentInput = {
  to: string;
  text: string;
};

export type MessageAgentResult = {
  conversationId: string;
  delivery: "noted" | "queued" | "started";
};

export type MessageAgent = (
  input: MessageAgentInput,
  options: { signal?: AbortSignal; toolCallId: string },
) => Promise<MessageAgentResult>;

export type AgentInstructionInput =
  | { kind: "person"; text: string }
  | { kind: "runtime"; text: string; requestText?: string };

export type RuntimeInstructionInput = Extract<
  AgentInstructionInput,
  { kind: "runtime" }
>;

export type AgentInstruction = {
  text: string;
  inputs?: readonly AgentInstructionInput[];
  provenance?: ThreadMessageProvenance;
  attachments?: readonly AgentAttachment[];
  storedAttachments?: readonly MessageAttachment[];
  inboundAttachmentCount?: number;
  omittedImageAttachmentCount?: number;
  context?: string | undefined;
  actor?: AgentInstructionActor;
  watch?: TurnWatch;
  switchPendingWorkspaces?: (
    switchSandbox: SwitchSandbox,
    signal?: AbortSignal,
  ) => Promise<Pick<AgentInstruction, "inputs" | "text">>;
};

export type AgentDispatch = {
  actor?: SystemActor;
  id: string;
  metadata?: Record<string, string> | undefined;
  plugin?: string;
  replyAttribution?: ReplyAttribution | undefined;
  outcomes?: TaskOutcome[] | undefined;
  skill?: string;
  declaresResult?: boolean;
};

export const AGENT_RUN_FEATURES = ["interactive-auth"] as const;

export type AgentFeature = (typeof AGENT_RUN_FEATURES)[number];

export type AgentRunState = {
  pendingAuth?: ThreadPendingAuthState | undefined;
  sandboxRef?: SandboxRef | undefined;
};

/*
 * TODO(dcramer): Remove Thread Message persistence from Delivery
 * implementations after the core Turn lifecycle stores each completed assistant
 * Message.
 */
export type Delivery = (message: AssistantMessage) => void | Promise<void>;

export class RetryableDeliveryError extends Error {
  constructor(cause: unknown) {
    super("Assistant delivery was transient or ambiguous", { cause });
    this.name = "RetryableDeliveryError";
  }
}

export type AgentDurability = {
  onInputCommitted?: (() => void | Promise<void>) | undefined;
  shouldYield?: (() => boolean) | undefined;
  checkIn?: (() => Promise<boolean>) | undefined;
  checkStop?: (() => Promise<void>) | undefined;
  drainSteeringMessages?:
    | ((
        accept: (messages: AgentSteeringMessage[]) => Promise<void>,
      ) => Promise<AgentSteeringMessage[]>)
    | undefined;
  hasSteeringMessages?: (() => Promise<boolean>) | undefined;
  recordPendingAuth?: (
    pendingAuth: ThreadPendingAuthState | undefined,
  ) => void | Promise<void>;
  onSandboxRefChanged?: (sandboxRef: SandboxRef) => void | Promise<void>;
};

export type AgentEvent =
  | { type: "status"; text: string }
  | {
      type: "tool_started";
      toolCallId: string;
      toolName: string;
      params: Record<string, unknown>;
    }
  | { type: "tool_finished"; report: ToolExecutionReport };

export type AgentEnvironment = {
  attachmentStorage?: AttachmentStorage | undefined;
  backgroundCompactionQueue?: BackgroundCompactionQueue | undefined;
  configuration?: Record<string, unknown> | undefined;
  conversationWorkQueue?: ThreadWorkQueue | undefined;
  bindSpawnAgent?: (run: AgentRun) => SpawnAgent | undefined;
  bindMessageAgent?: (
    run: AgentRun,
    agents: AgentTools,
  ) => MessageAgent | undefined;
  locationConfiguration?: LocationConfigurationService | undefined;
  skillDirs?: string[];
  sandboxTracePropagation?: SandboxEgressTracePropagationConfig | undefined;
  sandboxEgressSignals?: SandboxEgressSignalTransport | undefined;
  toolOverrides?: {
    imageGenerate?: ImageGenerateToolDeps;
    viewImage?: ViewImageToolDeps;
    webFetch?: WebFetchToolDeps;
    webSearch?: WebSearchToolDeps;
  };
};

export interface AgentHistory {
  messages: readonly PiMessage[];
  seqs: readonly number[];
}

export type AgentRun = {
  conversationId: string;
  parentConversationId?: string;
  turnId: string;
  runId?: string;

  instruction: AgentInstruction;
  history?: AgentHistory | undefined;

  actor?: Actor;
  actorIsApp?: boolean | undefined;
  credentialContext?: CredentialContext | undefined;
  source: Source;
  location?: Location;
  /*
   * TODO(dcramer): Remove AgentRun.destination after tool side effects use
   * feature-owned targets and place context comes from Location.
   */
  destination: Destination;
  surface?: AgentTurnSurface;
  dispatch?: AgentDispatch | undefined;

  /*
   * TODO(dcramer): Move ephemeral Slack credentials and conversation labels
   * into provider-owned tool/prompt context so the shared run edge stays
   * neutral.
   */
  slackChannel?: SlackChannelContext | undefined;
  slackActionToken?: SlackActionToken | undefined;
  toolChannelId?: string | undefined;

  authorization?: OAuthAuthorization | undefined;

  /*
   * TODO(dcramer): Issues #881 and #883 track a path for child agents to force
   * interactive auth when a delegated tool requires credentials the parent can
   * already request. Children currently disable it.
   */
  disabledFeatures?: readonly AgentFeature[] | undefined;
  deadlineAtMs?: number | undefined;
  signal?: AbortSignal | undefined;
  reasoning?: TurnReasoningLevel;
  environment?: AgentEnvironment;

  state?: AgentRunState;
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  delivery?: Delivery;
  durability?: AgentDurability;
};

export function isAgentRunFeatureDisabled(
  disabledFeatures: readonly AgentFeature[] | undefined,
  feature: AgentFeature,
): boolean {
  return disabledFeatures?.includes(feature) ?? false;
}

export function actorFromRun(
  run: Pick<AgentRun, "actor" | "dispatch" | "credentialContext">,
): Actor | undefined {
  if (run.dispatch?.actor) {
    return run.dispatch.actor;
  }
  if (run.actor) {
    return run.actor;
  }
  if (run.credentialContext && !("type" in run.credentialContext.actor)) {
    return run.credentialContext.actor;
  }
  return undefined;
}

export function assertRunConsistency(
  run: Pick<
    AgentRun,
    | "conversationId"
    | "source"
    | "location"
    | "destination"
    | "surface"
    | "actor"
    | "dispatch"
  >,
  thread?: { kind: ThreadKind; hasParent: boolean },
): void {
  const { destination, source } = run;
  switch (source.kind) {
    case "slack": {
      if (destination.platform !== "slack") {
        throw new TypeError(
          "Run source and destination platforms do not match",
        );
      }
      if (source.teamId !== destination.teamId) {
        throw new TypeError("Slack source and destination teams do not match");
      }
      break;
    }
    case "local": {
      if (destination.platform !== "local") {
        throw new TypeError(
          "Run source and destination platforms do not match",
        );
      }
      if (source.conversationId !== destination.conversationId) {
        throw new TypeError(
          "Source and destination conversation IDs do not match",
        );
      }
      if (
        run.surface !== "internal" &&
        destination.conversationId !== run.conversationId
      ) {
        throw new TypeError(
          "Source, destination, and run conversation IDs do not match",
        );
      }
      break;
    }
    case "web": {
      if (
        run.surface !== "internal" &&
        source.conversationId !== run.conversationId
      ) {
        throw new TypeError("Web source and run conversation IDs do not match");
      }
      switch (destination.platform) {
        case "local": {
          if (thread?.kind === "thread" && thread.hasParent) {
            break;
          }
          if (source.conversationId !== destination.conversationId) {
            throw new TypeError(
              "Source and destination conversation IDs do not match",
            );
          }
          if (
            run.surface !== "internal" &&
            destination.conversationId !== run.conversationId
          ) {
            throw new TypeError(
              "Source, destination, and run conversation IDs do not match",
            );
          }
          break;
        }
        case "slack":
          break;
      }
      break;
    }
    case "event":
    case "scheduled_automation":
    case "event_automation":
    case "plugin_dispatch":
    case "parent_message":
      return;
  }

  const actor = run.dispatch?.actor ?? run.actor;
  if (!actor || actor.platform === "system") {
    return;
  }
  if (actor.platform !== source.kind) {
    throw new TypeError(
      `Actor platform "${actor.platform}" does not match Source kind "${source.kind}"`,
    );
  }
  if (
    actor.platform === "slack" &&
    source.kind === "slack" &&
    actor.teamId !== source.teamId
  ) {
    throw new TypeError("Slack Actor team does not match Source team");
  }
}

export function toolInvocationDestination(
  run: Pick<AgentRun, "destination" | "toolChannelId">,
): Destination {
  if (run.destination.platform !== "slack" || !run.toolChannelId) {
    return run.destination;
  }
  return {
    platform: "slack",
    teamId: run.destination.teamId,
    channelId: run.toolChannelId,
  };
}

export function surfaceFromRun(
  run: Pick<AgentRun, "surface" | "source">,
): AgentTurnSurface {
  if (run.surface) {
    return run.surface;
  }
  /*
   * TODO(dcramer): Remove Source-based inference after every work owner and
   * deployed Turn checkpoint provides surface.
   */
  if (run.source.kind === "slack") {
    return "slack";
  }
  if (run.source.kind === "web") {
    return "api";
  }
  return "internal";
}
