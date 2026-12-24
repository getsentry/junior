import type { ThreadAccess } from "@/threads/access";
import type { Actor, Source } from "@sentry/junior-plugin-api";
import { TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE } from "@/chat/events/agent-event-type";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import type { Thread } from "@/threads/store";
import type { ThreadKind } from "@/records/thread-values";
import type { PromptMode, TurnInputSender } from "@/chat/system-prompt-rules";

export type AgentTools = "children" | "children_and_parent";

export type TurnBehavior = {
  delivery: "location" | "conversation";
  promptMode: PromptMode;
  sender?: TurnInputSender;
  idleNeedsPendingWork: boolean;
  waitsForSignIn: boolean;
  gated: boolean;
  sessionTasks: boolean;
  threadMetadata: boolean;
  relatedThreads: boolean;
  slackFacts: boolean;
  tools: {
    agents: AgentTools;
    inbox: boolean;
    joinLeave: boolean;
    userCustomization: boolean;
    settings: boolean;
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
  threadMetadata: true,
  relatedThreads: true,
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
  relatedThreads: false,
  tools: { ...ROOT.tools, settings: false },
};

const QUICK_QUESTION: TurnBehavior = {
  ...ROOT,
  relatedThreads: false,
};

const PERSON_IN_THREAD: TurnBehavior = {
  ...ROOT,
  promptMode: "thread",
  sender: "person",
  sessionTasks: false,
  relatedThreads: false,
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
  threadMetadata: false,
  relatedThreads: false,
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
  threadMetadata: true,
};

const AUTOMATION_RUN: TurnBehavior = {
  delivery: "conversation",
  promptMode: "automation",
  sender: "automation",
  idleNeedsPendingWork: true,
  waitsForSignIn: true,
  gated: true,
  sessionTasks: true,
  threadMetadata: false,
  relatedThreads: false,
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
  relatedThreads: false,
};

const LEAD: TurnBehavior = {
  ...ROOT,
  promptMode: "lead",
  sessionTasks: false,
  threadMetadata: false,
  tools: { ...ROOT.tools, joinLeave: false },
};

const LEAD_RUNTIME_TURN: TurnBehavior = {
  ...LEAD,
  tools: { ...LEAD.tools, settings: false },
};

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
  parentThreadId?: string | null;
}): boolean {
  return !thread.parentThreadId;
}

export function hasThreadMetadata(kind: ThreadKind): boolean {
  return kind !== "task";
}

export function canMoveToSpace(
  thread: Pick<Thread, "kind" | "parentThreadId" | "rootThreadId" | "spaceId">,
): boolean {
  if (thread.kind !== "thread") return false;
  if (isTopLevel(thread)) return thread.spaceId === undefined;
  return (
    thread.spaceId !== undefined &&
    thread.parentThreadId === thread.rootThreadId
  );
}

export function canBecomeSpaceRoot(
  thread: Pick<Thread, "kind" | "parentThreadId" | "spaceId">,
): boolean {
  return (
    thread.kind === "thread" &&
    isTopLevel(thread) &&
    thread.spaceId === undefined
  );
}

export function copiesRootVisibility(
  thread: Pick<Thread, "parentThreadId">,
): boolean {
  return !isTopLevel(thread);
}

export function isSpaceRootThread(
  thread: Pick<Thread, "parentThreadId" | "spaceId">,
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
  thread: Pick<Thread, "parentThreadId"> | undefined,
): boolean {
  return (
    behavior.delivery === "location" ||
    (!behavior.gated && thread !== undefined && isTopLevel(thread))
  );
}

export function isTopLevel(thread: Pick<Thread, "parentThreadId">): boolean {
  return !thread.parentThreadId;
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
  thread: Pick<Thread, "kind" | "parentThreadId">,
): boolean {
  return thread.kind === "thread" && !isTopLevel(thread);
}

export function postsStartCard(kind: ThreadKind | undefined): boolean {
  return kind === "thread";
}

export function watcherStartedThread(
  target: { parentThreadId?: string },
  watcherThreadId: string,
): boolean {
  return target.parentThreadId === watcherThreadId;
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

export function stopShowsWaitingInput(source: string): boolean {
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
  return source.kind === "parent_message" ? source.parentThreadId : undefined;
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
      return `${source.kind}:${source.threadId}`;
    case "event":
      return `event:${source.namespace}:${source.eventKey}`;
    case "scheduled_automation":
    case "event_automation":
    case "plugin_dispatch":
    case "parent_message":
      return source.kind;
  }
}

export function isMovableToSlack(
  thread: Pick<Thread, "threadId" | "location" | "parentThreadId">,
): boolean {
  return (
    thread.threadId.startsWith("local:web:") &&
    !thread.location &&
    !thread.parentThreadId
  );
}

export function canContinueInSlack(
  thread: Pick<Thread, "threadId" | "location" | "parentThreadId">,
  access: Pick<ThreadAccess, "isParticipant" | "visibility"> | undefined,
): boolean {
  return (
    access?.isParticipant === true &&
    access.visibility === "public" &&
    isMovableToSlack(thread)
  );
}
