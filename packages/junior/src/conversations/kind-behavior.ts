import type { Actor, Source } from "@sentry/junior-plugin-api";
import { TOP_LEVEL_AGENT_MESSAGE_EVENT_TYPE } from "@/chat/child-agents/result-event-type";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import type { RunDispatch } from "@/automations/dispatch-result";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import type { Conversation, ConversationKind } from "@/conversations/store";
import type { PromptMode, TurnInputSender } from "@/chat/system-prompt-rules";
import type { StaticToolName } from "@/chat/tool-support/registry";

/**
 * Which agent tools a Turn gets. `children`: spawnAgent, and messageAgent
 * when spawnAgent is available. `children_and_parent`: the same, but
 * messageAgent stays available to reach the parent when the Turn is too deep
 * to spawn.
 */
export type AgentTools = "children" | "children_and_parent";

/**
 * What one Turn does that depends on the Conversation kind and on who opened
 * the Turn. This module is the target home for those branches. The
 * `kind-behavior` baseline of the architecture check lists the legacy
 * branches that remain outside it.
 */
export type TurnBehavior = {
  /**
   * `location`: the runtime delivers the final response to the Location.
   * `conversation`: the final response stays in the Conversation. A child
   * agent's final response also goes to its parent, and an Automation run
   * posts only the text of its `reply` call.
   */
  delivery: "location" | "conversation";
  /**
   * The system prompt of the Turn. Every Turn of a Thread has the `thread`
   * mode, and every Turn of an Automation Conversation has the `automation`
   * mode, so each keeps one system prompt and one tool list.
   */
  promptMode: PromptMode;
  /**
   * Who sent the input of a Turn in a mode with two senders. The Turn context
   * states it, so the Turn follows only the mode's rules for that sender.
   */
  sender?: TurnInputSender;
  /**
   * An ended Turn starts a cache-warming idle period only while a child agent
   * or a Watch can start the next Turn. An Automation run almost never gets
   * an answer from a person.
   */
  idleNeedsPendingWork: boolean;
  /**
   * The Turn can pause until its web Actor signs in. A child agent's Turn
   * cannot wait for a person, even when it runs as the web user who started
   * it. Missing auth blocks it instead.
   */
  waitsForSignIn: boolean;
  /**
   * The Turn must end with `reply`, `noReply`, or `reportBlocked`, or it is
   * reminded once. Its final text is never delivered. Only an Automation run
   * is gated, because its reply goes to people in a channel.
   */
  gated: boolean;
  /**
   * Run the plugin tasks of a completed session, such as memory capture.
   * Memory is public, so a child agent never captures it.
   */
  sessionTasks: boolean;
  /**
   * A completed Turn updates the Conversation summary that search reads.
   * With `sessionTasks`, the session tasks run this update. It skips a Turn
   * from an Event, an Automation, or a plugin dispatch.
   */
  conversationMetadata: boolean;
  /**
   * The first request of the Conversation gets the open Conversations that
   * may cover the same work. A child agent, an Automation run, or a Quick
   * question already knows what it works on.
   */
  relatedConversations: boolean;
  /**
   * The runtime context states the Slack channel facts of the Turn's Slack
   * Location. A child agent keeps its root's Location, but it does not run
   * in that Slack thread, so it gets none.
   */
  slackFacts: boolean;
  tools: {
    agents: AgentTools;
    inbox: boolean;
    joinLeave: boolean;
    userCustomization: boolean;
    /**
     * The Turn changes settings for its person, such as the configuration of
     * its Slack channel or Space, or the Space that a Conversation is in.
     * Only a person's request changes them, so only a person's Turn has it.
     */
    settings: boolean;
    /**
     * The Turn has `reply`. Only a gated Turn has it. The reply goes to the
     * run's Destination, then its Slack thread.
     */
    reply: boolean;
    /**
     * Who gets a blocked report. `parent`: the parent agent. `automation`:
     * the Automation is blocked with the reason.
     */
    reportBlocked: "none" | "parent" | "automation";
    noReply: boolean;
    /**
     * The Turn's Slack write tools post to its Location, such as files,
     * reactions, and canvases. Only a root posts there. A child keeps its
     * root's Location for the Slack read tools, but it does not run in that
     * thread. Its files stay in its own Conversation, and its parent decides
     * what to post.
     */
    postsToLocation: boolean;
    /**
     * When set, the Turn lists only these core tools. It gets no run-built,
     * plugin, or MCP tools, and no skills.
     */
    only?: readonly string[];
    /**
     * Deferred tools that the Turn lists in the model tool list, because the
     * model needs them on most Turns.
     */
    direct?: readonly string[];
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

// A Turn on a root that no person sent, such as an Event. It did not come
// from a request, so it gets no related Conversations.
const ROOT_RUNTIME_TURN: TurnBehavior = {
  ...ROOT,
  relatedConversations: false,
  tools: { ...ROOT.tools, settings: false },
};

// A Quick question asks about its inherited history, so other work about the
// same topic, such as its own source, is only noise.
const QUICK_QUESTION: TurnBehavior = {
  ...ROOT,
  relatedConversations: false,
};

// A person's Turn in a Thread runs like a Turn on a root, and reports to the
// parent like every Turn of a child. Its child agents run as the person, like
// every child agent runs as the Actor of the Turn that started it.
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

// A child agent's Turn comes from its parent, its child agents, or its
// Watches. Its final response stays in its Conversation and is its reply to
// the parent. It has no `noReply`: every Turn reports to the parent, and the
// parent decides what to do with it.
const CHILD_AGENT_TURN: TurnBehavior = {
  delivery: "conversation",
  promptMode: "child_agent",
  idleNeedsPendingWork: false,
  waitsForSignIn: false,
  gated: false,
  sessionTasks: false,
  // Only its parent reads a Task, so a Task has no summary.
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

// Every Turn on a Thread that a person did not send.
const AGENT_IN_THREAD: TurnBehavior = {
  ...CHILD_AGENT_TURN,
  promptMode: "thread",
  sender: "agent",
  // People find a Thread by its summary.
  conversationMetadata: true,
};

// Every Turn of a Thread lists the tools of both senders, so the Thread keeps
// one tool list. The Turn's own tools say which of them it can use.
const THREAD_TOOLS: TurnBehavior["tools"] = {
  ...AGENT_IN_THREAD.tools,
  inbox: PERSON_IN_THREAD.tools.inbox,
  joinLeave: PERSON_IN_THREAD.tools.joinLeave,
  userCustomization: PERSON_IN_THREAD.tools.userCustomization,
  settings: PERSON_IN_THREAD.tools.settings,
  noReply: PERSON_IN_THREAD.tools.noReply,
};

// The dispatch Turn and every Watch Event Turn of an Automation run must
// answer. Their input is not a person's request, so they update no summary.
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

// A person who replies in an Automation run's thread gets a Turn that runs
// like a Turn on a root. It lists the run's tools, so the Conversation keeps
// one tool list, and its own tools have no `reply` or `reportBlocked`.
const PERSON_IN_AUTOMATION: TurnBehavior = {
  ...ROOT,
  promptMode: "automation",
  sender: "person",
  relatedConversations: false,
};

// A Lead finds, starts, and steers the Space's other Conversations, its
// child agents, and never does their work. So it gets only the tools for
// that and its questions to members, and no sandbox, skills, MCP, plugin,
// or provider tools. A child reads provider state for it. Automation tools
// stay out until a Lead can pick a Slack Destination for one.
const LEAD_TOOLS = [
  "startAgent",
  "messageAgent",
  "listAgents",
  "stopAgent",
  "archiveAgent",
  "searchConversationEvents",
  "readConversationEvent",
  "searchInboxItems",
  "askUserQuestion",
  "updateInboxItem",
  "searchEventTypes",
  "watchEvents",
  "watchTimer",
  "listWatches",
  "stopWatchingResources",
  "systemTime",
  "updateUserCustomization",
  "setConfiguration",
  "listSpaces",
  "moveConversationToSpace",
  "updateSpace",
  "noReply",
] as const satisfies readonly StaticToolName[];

// The tools a Lead uses on most Turns to find and follow its person's work.
const LEAD_DIRECT_TOOLS = [
  "listAgents",
  "searchConversationEvents",
  "readConversationEvent",
  "searchInboxItems",
  "searchEventTypes",
  "listWatches",
  "stopWatchingResources",
  "setConfiguration",
] as const satisfies readonly (typeof LEAD_TOOLS)[number][];

const LEAD: TurnBehavior = {
  ...ROOT,
  promptMode: "lead",
  sessionTasks: false,
  conversationMetadata: false,
  tools: {
    ...ROOT.tools,
    joinLeave: false,
    only: LEAD_TOOLS,
    direct: LEAD_DIRECT_TOOLS,
  },
};

// A Lead Turn that no person sent, such as a Watch Event or another agent's
// message. It lists the Lead's tools, so the Lead keeps one tool list, but
// it changes no settings: only a person's request does.
const LEAD_RUNTIME_TURN: TurnBehavior = {
  ...LEAD,
  tools: { ...LEAD.tools, settings: false },
};

/**
 * Return the behavior of one Turn. A `thread` with a parent runs like a
 * top-level `thread`, and also reports to its parent.
 */
export function turnBehavior(args: {
  kind: ConversationKind;
  hasParent: boolean;
  personInput: boolean;
}): TurnBehavior {
  switch (args.kind) {
    case "thread":
      if (args.hasParent) {
        return args.personInput ? PERSON_IN_THREAD : AGENT_IN_THREAD;
      }
      return args.personInput ? ROOT : ROOT_RUNTIME_TURN;
    // The fork note of a Quick question tells the model that it is read-only.
    case "quick_question":
      return args.personInput ? QUICK_QUESTION : ROOT_RUNTIME_TURN;
    case "automation":
      return args.personInput ? PERSON_IN_AUTOMATION : AUTOMATION_RUN;
    case "task":
      if (!args.personInput) return CHILD_AGENT_TURN;
      // Only an agent writes input to a task.
      throw new Error("A task Conversation cannot have a person's input");
    case "lead":
      return args.personInput ? LEAD : LEAD_RUNTIME_TURN;
  }
}

/**
 * Return the tools that every Turn of one Prompt mode lists. A Turn of a mode
 * with two senders can list more than its own tools. The listed tools that it
 * cannot use are disabled.
 */
export function promptModeTurnTools(mode: PromptMode): TurnBehavior["tools"] {
  switch (mode) {
    case "automation":
      return AUTOMATION_RUN.tools;
    case "child_agent":
      return CHILD_AGENT_TURN.tools;
    case "thread":
      return THREAD_TOOLS;
    case "conversation":
      return ROOT.tools;
    case "lead":
      return LEAD.tools;
  }
}

/**
 * Return whether a Conversation of this kind has Conversation metadata: a
 * title and a summary. Only its parent reads a Task, so a Task has none.
 */
export function hasConversationMetadata(kind: ConversationKind): boolean {
  return kind !== "task";
}

/**
 * Return whether a person can put a Conversation in a Space: a `thread` that
 * is a root with no Space or a Space root's child. A deeper child agent is in
 * the Space of its tree, and a Space's root, a Lead, an Automation run, or a
 * Task never moves.
 */
export function canMoveToSpace(
  conversation: Pick<
    Conversation,
    "kind" | "parentConversationId" | "rootConversationId" | "spaceId"
  >,
): boolean {
  if (conversation.kind !== "thread") return false;
  if (isTopLevel(conversation)) return conversation.spaceId === undefined;
  // A Space root's child is a direct child of a root that has a Space.
  return (
    conversation.spaceId !== undefined &&
    conversation.parentConversationId === conversation.rootConversationId
  );
}

/**
 * Return whether a person can make a Conversation the root of a new Space: a
 * `thread` that is a root with no Space. A Lead, an Automation run, or a
 * Quick question stays as it is, and a child is in the Space of its tree.
 */
export function canBecomeSpaceRoot(
  conversation: Pick<Conversation, "kind" | "parentConversationId" | "spaceId">,
): boolean {
  return (
    conversation.kind === "thread" &&
    isTopLevel(conversation) &&
    conversation.spaceId === undefined
  );
}

/**
 * Return whether a Conversation copies its root's visibility: it has a
 * parent. A root takes the visibility of its Destination or Space.
 */
export function copiesRootVisibility(
  conversation: Pick<Conversation, "parentConversationId">,
): boolean {
  return !isTopLevel(conversation);
}

/**
 * Return whether a Conversation is a Space's root: a root with a Space, of
 * any kind. Only the root stores its Space, and the Space's other
 * Conversations are in its tree.
 */
export function isSpaceRootConversation(
  conversation: Pick<Conversation, "parentConversationId" | "spaceId">,
): boolean {
  return isTopLevel(conversation) && conversation.spaceId !== undefined;
}

/**
 * Return whether a write keeps the stored parent: only when it names the
 * same one. A move into or out of a Space changes the parent under the
 * Conversation's lock, so no write from before the move reaches the row.
 */
export function keepsStoredParent(
  stored: string | null,
  incoming: string | undefined,
): boolean {
  return stored === (incoming ?? null);
}

/**
 * Whether a Turn's text posts to the Conversation's Location, when the Turn
 * may post there at all. A gated Turn posts only its `reply`.
 */
export function deliversToLocation(
  behavior: Pick<TurnBehavior, "delivery" | "gated">,
  conversation: Pick<Conversation, "parentConversationId"> | undefined,
): boolean {
  return (
    behavior.delivery === "location" ||
    (!behavior.gated && conversation !== undefined && isTopLevel(conversation))
  );
}

/** Return whether a Conversation has no parent. */
export function isTopLevel(
  conversation: Pick<Conversation, "parentConversationId">,
): boolean {
  return !conversation.parentConversationId;
}

/**
 * Return whether a Conversation of this kind may have this parent edge. A
 * `thread` may have a parent, a Task must, and an Automation run, a Lead, or
 * a Quick question never does.
 */
export function kindAllowsParent(
  kind: ConversationKind,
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

/** Return whether a Conversation is a child Thread: a `thread` with a parent. */
export function isThread(
  conversation: Pick<Conversation, "kind" | "parentConversationId">,
): boolean {
  return conversation.kind === "thread" && !isTopLevel(conversation);
}

/**
 * Return whether a new child agent posts its card with its parent's next
 * reply. People open and message a Thread; only its parent messages a Task.
 */
export function postsStartCard(kind: ConversationKind | undefined): boolean {
  return kind === "thread";
}

/**
 * Return whether the watcher started this Conversation, so it already has
 * the Watch that its parent edge makes and a second one would repeat it.
 */
export function watcherStartedConversation(
  target: { parentConversationId?: string },
  watcherConversationId: string,
): boolean {
  return target.parentConversationId === watcherConversationId;
}

/** Return whether a person sent input from this Source. */
export function isPersonInput(source: string | undefined): boolean {
  return source === "web" || source === "slack";
}

/**
 * Return whether an interrupt from this Source joins only its author's
 * running Turn. As main's web steering drain, another person's web message
 * waits for its own Turn, while a Slack mention ends the running Turn.
 */
export function steersOnlyOwnTurn(source: string): boolean {
  return source === "web";
}

/**
 * Return whether an input from this Source names its author's name when it
 * steers into a running Turn. Main restores a steered Slack message without
 * its author's profile (chat/task-execution/slack-work.ts:466-471, unlike
 * :413-416), so only a web message names it.
 */
export function steeredInputNamesAuthor(source: string): boolean {
  return source === "web";
}

/**
 * Return whether input from this Source shows the Conversation as `working`
 * as soon as it is accepted, before its Turn starts, as main's queued work
 * does (conversations/sql/store.ts). Only a web message is checked.
 */
export function showsWorkingWhenAccepted(source: string): boolean {
  return source === "web";
}

/**
 * Return whether a Turn from this Source answers only in the Conversation,
 * even when the Conversation has a Slack Location. The dashboard reads a web
 * Turn's answer from the history, so its Slack write tools post nothing.
 */
export function answersInConversation(source: string): boolean {
  return source === "web";
}

/**
 * Return whether a stop ends this Source's waiting input as a Turn that is
 * cancelled, as main's worker runs it (chat/task-execution/turn-cancel.ts).
 * Only a web message is checked.
 */
export function stopEndsWaitingInputAsTurn(source: string): boolean {
  return source === "web";
}

/**
 * Return the Actor that a child Turn's update carries to its parent, whose
 * Turn for it runs as that Actor. Only a Turn that agent work started (a
 * parent message, or an Event such as a child result) keeps its Actor. Any
 * other Turn, such as a person's Turn in a Thread or one with no Source,
 * reports as the Event system Actor, so the parent never gets its access.
 */
export function parentResultActor(
  actor: Actor,
  source: string | undefined,
): Actor {
  return source === "parent_message" || source === "event"
    ? actor
    : EVENT_SYSTEM_ACTOR;
}

/** The Conversation that sent a parent message, if the Source is one. */
export function parentMessageSender(source: Source): string | undefined {
  return source.kind === "parent_message"
    ? source.parentConversationId
    : undefined;
}

/**
 * Return whether a parent message came from the stored parent. As main's
 * sender check, only that parent gives its child work.
 */
export function isFromStoredParent(
  source: Source,
  storedParent: string | undefined,
): boolean {
  const sender = parentMessageSender(source);
  return sender !== undefined && sender === storedParent;
}

/** Narrow a Source to one that a person sent input from. */
export function isPersonSource(
  source: Source,
): source is Extract<Source, { kind: "slack" | "web" }> {
  return isPersonInput(source.kind);
}

/**
 * Return the chat platform of a Source that a person writes from, or
 * undefined for a runtime Source, such as an event or an Automation.
 */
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

/**
 * Return who wrote the current instruction of a Run from this Source:
 * a person, an Automation's stored instruction, an agent's brief, or an
 * Event. A parent agent's task and another top-level agent's message are
 * briefs.
 */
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

/** Return a short label that names a Source, such as `slack:T1:C1`. */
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

/**
 * Return whether the runtime delivers the final response of a Slack or
 * dispatch run. Only root Conversations reach these paths, so only an
 * Automation run keeps its final response in the Conversation. A dispatch
 * with no outcomes delivers nothing.
 */
export function deliversFinalText(dispatch: RunDispatch): boolean {
  return dispatch?.outcomes?.length !== 0 && !dispatch?.declaresResult;
}

/**
 * Return whether the runtime may post a failure reply or a status notice,
 * such as an auth prompt, for a run outside `finishedRunReply`. The rule is
 * the same as for a final response. A chat Turn may post, also in a thread
 * that an Automation Conversation owns. An Automation run posts only its
 * `reply` text; its failed execution shows on the Automation.
 */
export function postsRunNotices(dispatch: RunDispatch): boolean {
  return deliversFinalText(dispatch);
}

/**
 * Return whether the task instructions of a dispatch run can invoke skills.
 * Only an Automation creator writes them. Another dispatch, such as a plugin
 * dispatch, has no person's text.
 */
export function dispatchInstructionsInvokeSkills(
  dispatch: RunDispatch,
): boolean {
  return dispatch?.declaresResult === true;
}
