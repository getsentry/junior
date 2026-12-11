import type { MessageAttachment } from "@/chat/attachments/input";
/** Input for one Run through Junior's agent. */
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
import type { SlackConversationContext } from "@/chat/slack/conversation-context";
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

/** One attachment the model may see for the current instruction. */
export type AgentAttachment = {
  attachmentId?: string;
  data?: Buffer;
  mediaType: string;
  filename?: string;
  promptText?: string;
};

/** Instruction author metadata used for prompt labels and provenance. */
export type AgentInstructionActor = {
  authorId?: string;
  authorName?: string;
  /**
   * Slack message ts for the instruction when known.
   * TODO(dcramer): Use a provider-neutral message id after prompt attributes no
   * longer require the Slack timestamp.
   */
  slackTs?: string;
};

/** One mid-turn steered user message drained from the durable mailbox. */
export type AgentSteeringMessage = {
  actor?: AgentInstructionActor | undefined;
  /** `runtime` text is already a rendered input tag. Omitted means `person`. */
  kind?: AgentInstructionInput["kind"];
  /** Provenance of this queued/steered message, carrying its original author. */
  provenance: ThreadMessageProvenance;
  omittedImageAttachmentCount?: number;
  text: string;
  timestampMs?: number;
  attachments?: AgentAttachment[];
  /** Stored files that the agent runner loads into `attachments`. */
  storedAttachments?: readonly MessageAttachment[];
};

/** Model-safe input for one asynchronously delegated child-agent task. */
export type SpawnAgentInput = {
  agentType?: AgentType;
  /** The child starts with the parent's history. */
  fork?: boolean;
  /** Omitted means a Task. */
  kind?: ChildAgentKind;
  name?: string;
  reasoningLevel?: TurnReasoningLevel;
  task: string;
  title?: string;
};

/** Handle returned after a child-agent task is durably scheduled. */
export type SpawnAgentResult = {
  childConversationId: string;
};

/** Runtime-bound child-agent capability exposed to model-facing tool wiring. */
export type SpawnAgent = (
  input: SpawnAgentInput,
  options: { signal?: AbortSignal; toolCallId: string },
) => Promise<SpawnAgentResult>;

/**
 * Model-safe input for one message to the parent, a child agent, or another
 * top-level agent.
 */
export type MessageAgentInput = {
  /**
   * `parent`, the name or Conversation id of a child agent, or the
   * Conversation id of another top-level agent.
   */
  to: string;
  text: string;
};

/** How one message reached its target agent. */
export type MessageAgentResult = {
  conversationId: string;
  /**
   * `started`: the target child agent starts work on the message now.
   * `queued`: the target reads it after its current work. `noted`: the
   * sender is stopped, so the child got it as a Conversation note and
   * started no work.
   */
  delivery: "noted" | "queued" | "started";
};

/**
 * Runtime-bound capability to message the parent, a child agent, or another
 * top-level agent.
 */
export type MessageAgent = (
  input: MessageAgentInput,
  options: { signal?: AbortSignal; toolCallId: string },
) => Promise<MessageAgentResult>;

/**
 * One input of a Turn. Each input is its own prompt content part, in order.
 * A `person` input is words that a person typed; the prompt shows it in
 * `<current-instruction>` with the Actor of the instruction. A `runtime`
 * input is already rendered as its own tag by the runtime, such as `<task>`,
 * `<agent-result>`, or `<question-answer>`. `requestText` holds the
 * request words inside a runtime input, without its tags and generic
 * instructions, such as the text answer of an Inbox item or the task that a
 * parent agent wrote.
 */
export type AgentInstructionInput =
  | { kind: "person"; text: string }
  | { kind: "runtime"; text: string; requestText?: string };

/** A prompt input that the runtime rendered, such as an Event or a result. */
export type RuntimeInstructionInput = Extract<
  AgentInstructionInput,
  { kind: "runtime" }
>;

/** Current user instruction for one agent-run slice. */
export type AgentInstruction = {
  /** Text of every input, for skill commands and action review. */
  text: string;
  /**
   * Prompt inputs in order. Omitted means one person input: `text` by
   * `actor`.
   */
  inputs?: readonly AgentInstructionInput[];
  /**
   * Provenance of the inputs. Omitted means an instruction of the Run's
   * Actor. An instruction with no Actor is an agent's, such as a parent
   * agent task.
   */
  provenance?: ThreadMessageProvenance;
  attachments?: readonly AgentAttachment[];
  /** Durable web file references, resolved by the host before execution. */
  storedAttachments?: readonly MessageAttachment[];
  inboundAttachmentCount?: number;
  omittedImageAttachmentCount?: number;
  /** Host-owned turn context shown to the model near the instruction. */
  context?: string | undefined;
  actor?: AgentInstructionActor;
  /** The Watch whose Events started this Turn, when it has a creator. */
  watch?: TurnWatch;
  /**
   * Switch the sandbox for the Turn's pending Workspace switches, once the
   * run has its sandbox. Returns the inputs, which show each outcome.
   */
  switchPendingWorkspaces?: (
    switchSandbox: SwitchSandbox,
    signal?: AbortSignal,
  ) => Promise<Pick<AgentInstruction, "inputs" | "text">>;
};

/** Dispatch identity carried on plugin-authored runs. */
export type AgentDispatch = {
  actor?: SystemActor;
  id: string;
  metadata?: Record<string, string> | undefined;
  plugin?: string;
  replyAttribution?: ReplyAttribution | undefined;
  /** Visible effects after successful work. */
  outcomes?: TaskOutcome[] | undefined;
  /**
   * Skill that an Automation in skill mode runs. The run invokes it like an
   * explicit skill, so a skill with `disable-model-invocation` loads too.
   */
  skill?: string;
  /**
   * The run is an Automation run. It gets no Delivery, and only the text of
   * its `reply` call posts. The dispatch layer sets this once.
   */
  declaresResult?: boolean;
};

/** Optional agent capabilities that a run slice can turn off. */
export const AGENT_RUN_FEATURES = ["interactive-auth"] as const;

/** One optional agent capability controlled per run. */
export type AgentFeature = (typeof AGENT_RUN_FEATURES)[number];

/** Already-loaded resume state for this conversation. */
export type AgentRunState = {
  pendingAuth?: ThreadPendingAuthState | undefined;
  /** Persisted sandbox reuse state from prior slices of this conversation. */
  sandboxRef?: SandboxRef | undefined;
};

/**
 * Delivers completed tool-free assistant messages in model order.
 *
 * The runner must commit the preceding agent boundary before invoking this
 * port; the accepted reply transaction appends only this message.
 *
 * TODO(dcramer): Remove Conversation Message persistence from Delivery
 * implementations after the core Turn lifecycle stores each completed
 * assistant Message.
 */
export type Delivery = (message: AssistantMessage) => void | Promise<void>;

/** Resume the agent turn after a transient or ambiguous delivery failure. */
export class RetryableDeliveryError extends Error {
  constructor(cause: unknown) {
    super("Assistant delivery was transient or ambiguous", { cause });
    this.name = "RetryableDeliveryError";
  }
}

/** Durable-worker ports that commit or update resumable run state. */
export type AgentDurability = {
  onInputCommitted?: (() => void | Promise<void>) | undefined;
  /** Return true when the durable worker should pause at the next Pi boundary. */
  shouldYield?: (() => boolean) | undefined;
  /**
   * Return false when the durable worker no longer holds the Conversation
   * Lease. The run checks it before each saved step and each reply.
   */
  checkIn?: (() => Promise<boolean>) | undefined;
  /**
   * Read the stored stop of the Conversation and abort the Run's signal when
   * it stopped. The run calls it before each later model step.
   */
  checkStop?: (() => Promise<void>) | undefined;
  drainSteeringMessages?:
    | ((
        accept: (messages: AgentSteeringMessage[]) => Promise<void>,
      ) => Promise<AgentSteeringMessage[]>)
    | undefined;
  recordPendingAuth?: (
    pendingAuth: ThreadPendingAuthState | undefined,
  ) => void | Promise<void>;
  onSandboxRefChanged?: (sandboxRef: SandboxRef) => void | Promise<void>;
};

/** Best-effort progress events. Failures here never affect the run. */
export type AgentEvent =
  | { type: "status"; text: string }
  | {
      type: "tool_started";
      toolCallId: string;
      toolName: string;
      params: Record<string, unknown>;
    }
  | { type: "tool_finished"; report: ToolExecutionReport };

/** Resolved environment and optional per-run tool test overrides. */
export type AgentEnvironment = {
  attachmentStorage?: AttachmentStorage | undefined;
  /** Queue for background compaction jobs. Without it, Turns request none. */
  backgroundCompactionQueue?: BackgroundCompactionQueue | undefined;
  configuration?: Record<string, unknown> | undefined;
  /** Queue of the app, for tools that wake other Conversations. */
  conversationWorkQueue?: ThreadWorkQueue | undefined;
  /**
   * Bind the child-agent start of `startAgent` to a Run, with the
   * authority of that Run. Tool wiring binds it only when the Turn's
   * behavior gives it agent tools.
   */
  bindSpawnAgent?: (run: AgentRun) => SpawnAgent | undefined;
  /** Bind messageAgent to a Run, for the agent tools that its Turn gets. */
  bindMessageAgent?: (
    run: AgentRun,
    agents: AgentTools,
  ) => MessageAgent | undefined;
  locationConfiguration?: LocationConfigurationService | undefined;
  skillDirs?: string[];
  /** Per-slice override for app-owned sandbox egress trace propagation. */
  sandboxTracePropagation?: SandboxEgressTracePropagationConfig | undefined;
  /** Per-slice sandbox egress signal storage override. */
  sandboxEgressSignals?: SandboxEgressSignalTransport | undefined;
  toolOverrides?: {
    imageGenerate?: ImageGenerateToolDeps;
    viewImage?: ViewImageToolDeps;
    webFetch?: WebFetchToolDeps;
    webSearch?: WebSearchToolDeps;
  };
};

/**
 * Committed agent messages with the event seq of each, from one projection.
 * A Turn owns the messages above its `turn_started` seq.
 */
export interface AgentHistory {
  messages: readonly PiMessage[];
  seqs: readonly number[];
}

/**
 * One bounded attempt to advance a Turn.
 *
 * Build identity, instruction, history, delivery, and durability here. Bind
 * stable model/stream composition when creating the runner, not on each run.
 */
export type AgentRun = {
  /** Durable conversation advanced by this run. */
  conversationId: string;
  /** Parent Conversation. Unset for a root. Use it only as the tree edge. */
  parentConversationId?: string;
  /** Stable turn advanced across this run and any continuation runs. */
  turnId: string;
  /** Optional bounded-run identifier used only for observability. */
  runId?: string;

  instruction: AgentInstruction;
  /** Durable Pi transcript for this conversation, excluding ephemeral turn context. */
  history?: AgentHistory | undefined;

  /**
   * Who this run executes as. Prefer always setting this. Derive
   * `credentialContext` with `credentialContextForActor(actor, subject?)`
   * unless a caller already bound credentials.
   */
  actor?: Actor;
  /**
   * The Actor is an app or bot that wrote the request, not a person. Tools
   * that need a person, such as Inbox items, see no person in this Run.
   */
  actorIsApp?: boolean | undefined;
  /** Credential authority projected from actor (plus optional subject). */
  credentialContext?: CredentialContext | undefined;
  source: Source;
  /** Conversation Location available to this Run. */
  location?: Location;
  // TODO(dcramer): Remove AgentRun.destination after tool side effects use
  // feature-owned targets and place context comes from Location.
  destination: Destination;
  surface?: AgentTurnSurface;
  dispatch?: AgentDispatch | undefined;

  /**
   * TODO(dcramer): Move ephemeral Slack credentials and conversation labels into
   * provider-owned tool/prompt context so the shared run edge stays neutral.
   */
  slackConversation?: SlackConversationContext | undefined;
  slackActionToken?: SlackActionToken | undefined;
  toolChannelId?: string | undefined;

  /** Surface-owned OAuth state and private delivery capabilities. */
  authorization?: OAuthAuthorization | undefined;

  /**
   * Optional agent capabilities disabled for this run slice.
   * `interactive-auth` blocks pausing to send an OAuth link; missing credentials
   * hard-fail instead. Default is enabled when omitted.
   * TODO(dcramer): Issues #881 and #883 track a path for child agents to
   * force interactive auth when a delegated tool requires credentials the
   * parent can already request. Children currently disable it.
   */
  disabledFeatures?: readonly AgentFeature[] | undefined;
  /** Absolute wall-clock deadline for this host request, in milliseconds. */
  deadlineAtMs?: number | undefined;
  /** Cancels provider work when the owning host request is abandoned. */
  signal?: AbortSignal | undefined;
  /** Explicit per-agent reasoning level. Overrides the configured default. */
  reasoning?: TurnReasoningLevel;
  environment?: AgentEnvironment;

  state?: AgentRunState;
  /** Best-effort progress only. */
  onEvent?: (event: AgentEvent) => void | Promise<void>;
  delivery?: Delivery;
  durability?: AgentDurability;
};

/** Return whether one optional agent capability is disabled for this run. */
export function isAgentRunFeatureDisabled(
  disabledFeatures: readonly AgentFeature[] | undefined,
  feature: AgentFeature,
): boolean {
  return disabledFeatures?.includes(feature) ?? false;
}

/** Resolve the explicit actor, dispatch actor, or credential actor for this run. */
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

/**
 * Reject contradictory provider coordinates before the run touches state.
 * `conversation` comes from the stored Conversation, never from the Run.
 */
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
  conversation?: { kind: ThreadKind; hasParent: boolean },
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
          // A person's Turn in a Thread replies in the Thread. Its
          // Destination is the Thread's own copy of its root's.
          if (conversation?.kind === "thread" && conversation.hasParent) {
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
      // These Sources do not identify the Actor's platform.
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

/** Route tool side effects to the tool channel when one overrides the destination. */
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

/** Infer the run surface when the caller did not state one. */
export function surfaceFromRun(
  run: Pick<AgentRun, "surface" | "source">,
): AgentTurnSurface {
  if (run.surface) {
    return run.surface;
  }
  // TODO(dcramer): Remove Source-based inference after every work owner and
  // deployed Turn checkpoint provides surface.
  if (run.source.kind === "slack") {
    return "slack";
  }
  if (run.source.kind === "web") {
    // Web/dashboard turns share the non-Slack api surface with agent-dispatch.
    return "api";
  }
  return "internal";
}
