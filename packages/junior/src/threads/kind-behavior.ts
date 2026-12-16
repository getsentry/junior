import type { Actor, Source } from "@sentry/junior-plugin-api";
import { TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import type { RunDispatch } from "@/automations/dispatch-result";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import type { Thread, ThreadKind } from "@/threads/store";
import type { PromptMode, TurnInputSender } from "@/chat/system-prompt-rules";

export type AgentTools = "children" | "children_and_parent";

export type TurnBehavior = {
  delivery: "location" | "conversation";
  promptMode: PromptMode;
  sender?: TurnInputSender;
  idleNeedsPendingWork: boolean;
  waitsForSignIn: boolean;
  /** Only an explicit reply can post. An Automation run must answer. */
  gated: boolean;
  sessionTasks: boolean;
  conversationMetadata: boolean;
  relatedConversations: boolean;
  slackFacts: boolean;
  tools: {
    agents: AgentTools;
    inbox: boolean;
    joinLeave: boolean;
    userCustomization: boolean;
    settings: boolean;
    /**
     * The Turn can post an explicit reply.
     */
    reply: boolean;
    reportBlocked: "none" | "parent" | "automation";
    noReply: boolean;
    postsToLocation: boolean;
  };
};

const ROOT: TurnBehavior = {
  delivery: "location",
  promptMode: "conversation",
  idleNeedsPendingWork: false,
  waitsForSignIn: true,
  gated: false,
  sessionTasks: true,
  conversationMetadata: true,
  relatedConversations: true,
  slackFacts: true,
  tools: {
    agents: "children",
    inbox: true,
    joinLeave: true,
    userCustomization: true,
    settings: true,
    reply: false,
    reportBlocked: "none",
    noReply: true,
    postsToLocation: true,
  },
};

const ROOT_RUNTIME_TURN: TurnBehavior = {
  ...ROOT,
  relatedConversations: false,
  tools: { ...ROOT.tools, settings: false },
};

const QUICK_QUESTION: TurnBehavior = {
  ...ROOT,
  relatedConversations: false,
};

const PERSON_IN_THREAD: TurnBehavior = {
  ...ROOT,
  promptMode: "thread",
  sender: "person",
  sessionTasks: false,
  relatedConversations: false,
  slackFacts: false,
  tools: {
    ...ROOT.tools,
    agents: "children_and_parent",
    postsToLocation: false,
  },
};

const CHILD_AGENT_TURN: TurnBehavior = {
  delivery: "conversation",
  promptMode: "child_agent",
  idleNeedsPendingWork: false,
  waitsForSignIn: false,
  gated: false,
  sessionTasks: false,
  conversationMetadata: false,
  relatedConversations: false,
  slackFacts: false,
  tools: {
    agents: "children_and_parent",
    inbox: false,
    joinLeave: false,
    userCustomization: false,
    settings: false,
    reply: false,
    reportBlocked: "parent",
    noReply: false,
    postsToLocation: false,
  },
};

const AGENT_IN_THREAD: TurnBehavior = {
  ...CHILD_AGENT_TURN,
  promptMode: "thread",
  sender: "agent",
  conversationMetadata: true,
};

const AUTOMATION_RUN: TurnBehavior = {
  delivery: "conversation",
  promptMode: "automation",
  sender: "automation",
  idleNeedsPendingWork: true,
  waitsForSignIn: true,
  gated: true,
  sessionTasks: true,
  conversationMetadata: false,
  relatedConversations: false,
  slackFacts: true,
  tools: {
    ...ROOT.tools,
    settings: false,
    reply: true,
    reportBlocked: "automation",
  },
};

const PERSON_IN_AUTOMATION: TurnBehavior = {
  ...ROOT,
  promptMode: "automation",
  sender: "person",
  relatedConversations: false,
};

// The Lead is the only voice in its Location. Its children own all writes.
const LEAD: TurnBehavior = {
  ...ROOT,
  delivery: "conversation",
  gated: true,
  promptMode: "lead",
  sender: "person",
  sessionTasks: false,
  conversationMetadata: false,
  tools: {
    ...ROOT.tools,
    joinLeave: false,
    settings: false,
    userCustomization: false,
    postsToLocation: false,
    reply: true,
    noReply: false,
  },
};

const LEAD_RUNTIME_TURN: TurnBehavior = {
  ...LEAD,
  sender: "agent",
  relatedConversations: false,
};

/** Whether this Thread coordinates work through explicit replies. */
export function isLead(kind: string | null | undefined): boolean {
  return kind === "lead";
}

/**
 * Return the behavior of one Turn. A `thread` with a parent runs like a
 * top-level `thread`, and also reports to its parent.
 */
export function turnBehavior(args: {
  kind: ThreadKind;
  hasParent: boolean;
  personInput: boolean;
}): TurnBehavior {
  switch (args.kind) {
    case "thread":
      if (args.hasParent) {
        return args.personInput ? PERSON_IN_THREAD : AGENT_IN_THREAD;
      }
      return args.personInput ? ROOT : ROOT_RUNTIME_TURN;
    case "quick_question":
      return args.personInput ? QUICK_QUESTION : ROOT_RUNTIME_TURN;
    case "automation":
      return args.personInput ? PERSON_IN_AUTOMATION : AUTOMATION_RUN;
    case "task":
      if (!args.personInput) return CHILD_AGENT_TURN;
      throw new Error("A task Thread cannot have a person's input");
    case "lead":
      return args.personInput ? LEAD : LEAD_RUNTIME_TURN;
  }
}

export const LISTED_TURN_TOOLS: TurnBehavior["tools"] = {
  ...ROOT.tools,
  reply: true,
  reportBlocked: "parent",
};

export const UNLISTED_KINDS = [
  "quick_question",
] as const satisfies readonly ThreadKind[];

export type ListedThreadKind = Exclude<
  ThreadKind,
  (typeof UNLISTED_KINDS)[number]
>;

export function isForkable(thread: {
  parentConversationId?: string | null;
}): boolean {
  return !thread.parentConversationId;
}

export function hasThreadMetadata(kind: ThreadKind): boolean {
  return kind !== "task";
}

export function canMoveToSpace(
  thread: Pick<
    Thread,
    "kind" | "parentConversationId" | "rootConversationId" | "spaceId"
  >,
): boolean {
  if (thread.kind !== "thread") return false;
  if (isTopLevel(thread)) return thread.spaceId === undefined;
  return (
    thread.spaceId !== undefined &&
    thread.parentConversationId === thread.rootConversationId
  );
}

export function canBecomeSpaceRoot(
  thread: Pick<Thread, "kind" | "parentConversationId" | "spaceId">,
): boolean {
  return (
    thread.kind === "thread" &&
    isTopLevel(thread) &&
    thread.spaceId === undefined
  );
}

export function copiesRootVisibility(
  thread: Pick<Thread, "parentConversationId">,
): boolean {
  return !isTopLevel(thread);
}

export function isSpaceRootThread(
  thread: Pick<Thread, "parentConversationId" | "spaceId">,
): boolean {
  return isTopLevel(thread) && thread.spaceId !== undefined;
}

export function keepsStoredParent(
  stored: string | null,
  incoming: string | undefined,
): boolean {
  return stored === (incoming ?? null);
}

export function deliversToLocation(
  behavior: Pick<TurnBehavior, "delivery" | "gated">,
  thread: Pick<Thread, "parentConversationId"> | undefined,
): boolean {
  return (
    behavior.delivery === "location" ||
    (!behavior.gated && thread !== undefined && isTopLevel(thread))
  );
}

export function isTopLevel(
  thread: Pick<Thread, "parentConversationId">,
): boolean {
  return !thread.parentConversationId;
}

export function kindAllowsParent(
  kind: ThreadKind,
  hasParent: boolean,
): boolean {
  switch (kind) {
    case "thread":
      return true;
    case "task":
      return hasParent;
    case "automation":
    case "lead":
    case "quick_question":
      return !hasParent;
  }
}

export function isThread(
  thread: Pick<Thread, "kind" | "parentConversationId">,
): boolean {
  return thread.kind === "thread" && !isTopLevel(thread);
}

export function postsStartCard(kind: ThreadKind | undefined): boolean {
  return kind === "thread";
}

export function watcherStartedThread(
  target: { parentConversationId?: string },
  watcherThreadId: string,
): boolean {
  return target.parentConversationId === watcherThreadId;
}

export function isPersonInput(source: string | undefined): boolean {
  return source === "web" || source === "slack";
}

export function steersOnlyOwnTurn(source: string): boolean {
  return source === "web";
}

export function steeredInputNamesAuthor(source: string): boolean {
  return source === "web";
}

export function showsWorkingWhenAccepted(source: string): boolean {
  return source === "web";
}

export function answersInThread(source: string): boolean {
  return source === "web";
}

export function stopEndsWaitingInputAsTurn(source: string): boolean {
  return source === "web";
}

export function parentResultActor(
  actor: Actor,
  source: string | undefined,
): Actor {
  return source === "parent_message" || source === "event"
    ? actor
    : EVENT_SYSTEM_ACTOR;
}

export function parentMessageSender(source: Source): string | undefined {
  return source.kind === "parent_message"
    ? source.parentConversationId
    : undefined;
}

export function isFromStoredParent(
  source: Source,
  storedParent: string | undefined,
): boolean {
  const sender = parentMessageSender(source);
  return sender !== undefined && sender === storedParent;
}

export function isPersonSource(
  source: Source,
): source is Extract<Source, { kind: "slack" | "web" }> {
  return isPersonInput(source.kind);
}

export function personSourcePlatform(
  source: Source,
): "slack" | "local" | "web" | undefined {
  switch (source.kind) {
    case "slack":
    case "local":
    case "web":
      return source.kind;
    case "event":
    case "scheduled_automation":
    case "event_automation":
    case "plugin_dispatch":
    case "parent_message":
      return undefined;
  }
}

export function instructionAuthor(
  source: Source,
): "person" | "automation" | "brief" | "event" {
  switch (source.kind) {
    case "slack":
    case "local":
    case "web":
      return "person";
    case "scheduled_automation":
    case "event_automation":
      return "automation";
    case "parent_message":
      return "brief";
    case "event":
      return source.namespace === CORE_EVENT_NAMESPACE &&
        source.eventType === TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE
        ? "brief"
        : "event";
    case "plugin_dispatch":
      return "event";
  }
}

export function sourceLabel(source: Source): string {
  switch (source.kind) {
    case "slack":
      return `slack:${source.teamId}:${source.channelId}`;
    case "web":
    case "local":
      return `${source.kind}:${source.conversationId}`;
    case "event":
      return `event:${source.namespace}:${source.eventKey}`;
    case "scheduled_automation":
    case "event_automation":
    case "plugin_dispatch":
    case "parent_message":
      return source.kind;
  }
}

export function deliversFinalText(dispatch: RunDispatch): boolean {
  return dispatch?.outcomes?.length !== 0 && !dispatch?.declaresResult;
}

export function postsRunNotices(dispatch: RunDispatch): boolean {
  return deliversFinalText(dispatch);
}

export function dispatchInstructionsInvokeSkills(
  dispatch: RunDispatch,
): boolean {
  return dispatch?.declaresResult === true;
}
