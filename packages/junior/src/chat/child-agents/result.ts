import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import type { Actor } from "@/chat/actor";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import type { EventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { enqueueAutomatedInput } from "@/conversations/session-stop";
import { getConversationStoppedAtMs } from "@/conversations/stop-state";
import { parentResultActor } from "@/conversations/kind-behavior";
import { workerLostTurnUpdate } from "@/conversations/turn-update";
import { publishAgentUpdate } from "@/conversations/watch-events";
import { buildDeterministicTurnId } from "@/chat/state/turn-id";
import { listActiveMailboxTurns } from "@/chat/task-execution/mailbox-turn";
import type { InboundMessageSender } from "@/chat/task-execution/message-sender";
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import {
  getConversationWorkState,
  type InboundMessage,
  type RenderInboundText,
} from "@/chat/task-execution/store";
import { readChildConversationSender } from "./child-input";
import { resultAuthorId } from "./sender-actors";
import { getAgentMessageId, getAgentReplyMessageId } from "./ids";
import { listChildMessages, type ChildMessage } from "./child-message";
import { childAgentStillWorks } from "./store";
import { renderDataTag } from "@/chat/input-tags";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import {
  listUnreportedCoreSiblingAgents,
  listUnreportedSiblingAgents,
} from "./list";
import {
  recordChildAgentEnded,
  recordCoreChildAgentEnded,
  type SubagentOutcome,
} from "./markers";
import {
  AGENT_MESSAGE_EVENT_TYPE,
  AGENT_UPDATE_EVENT_TYPE,
} from "./result-event-type";
import { renderAgentResult, type AgentUpdateStatus } from "./agent-update";
import type { ChildAgent, ChildAgentSender } from "./types";

// TODO(dcramer): Add a `waiting` agent update from a child when it can pause
// for input or auth instead of failing (#881).

/**
 * Render the parent agent input for one child agent result as one
 * `<agent-result>`, the agent update that a Watch on the child also gets.
 * It says how to act on its status. A Lead's done result also reminds it
 * that only a status update with no news needs no reply.
 */
function renderResultInput(
  sender: ChildAgentSender,
  result: { output: string; status: AgentUpdateStatus },
  openSiblings: readonly ChildAgent[],
): string {
  const agentResult = renderAgentResult({
    conversationId: sender.childConversationId,
    name: sender.agentName,
    source: "child_agent",
    title: sender.title,
    update: { status: result.status, text: result.output },
    use: resultUse(result.status, openSiblings.length > 0),
    // Fan-out: one Turn per result would post partial findings. Name the
    // open siblings so the parent can wait for them.
    waitingOn: openSiblings.length
      ? openSiblings.map(siblingLabel).join(", ")
      : undefined,
  });
  return result.status === "done"
    ? withNoReplyReminder(sender, agentResult)
    : agentResult;
}

const MENTION_USE =
  'It names people by their Slack mention. Write to a person that it names as "you", not in the third person.';

const STATUS_USE: Record<AgentUpdateStatus, string> = {
  blocked:
    "It is missing something. If you can give it, send it to the child agent. If only a person can, such as an approval, ask them and name the exact action, or change the question that you already asked for this block. Their earlier messages do not give that approval, also when they asked for the work, so do not tell the child agent that it has approval. After they answer, pass the answer to the child agent with that action and tell it to try again. If nobody here can give it, tell people what is missing.",
  done: "Continue the work with its result, and do not repeat what it did.",
  failed:
    "If you still need this work, ask the same child agent to try again, or tell people what is blocked.",
  stopped:
    "It was stopped on purpose. Do not start this work again unless a person asks.",
  waiting: "",
};

function resultUse(status: AgentUpdateStatus, waiting: boolean): string {
  return [
    STATUS_USE[status],
    waiting
      ? "The agents in `waiting_on` have not reported yet. Unless this result is useful to people alone, wait for them before you report."
      : "",
    MENTION_USE,
  ]
    .filter(Boolean)
    .join(" ");
}

const NO_REPLY_REMINDER = `If this is only a status update with no news for people, end with \`${NO_REPLY_TOOL_NAME}\`. A done signal that is now true is news.`;

// A blocked, failed, or stopped child needs the parent to act, so only a
// child's done result and its messages get the reminder. Only a root's Turn
// has `noReply`.
function withNoReplyReminder(sender: ChildAgentSender, input: string): string {
  return sender.parentIsRoot ? `${input}\n${NO_REPLY_REMINDER}` : input;
}

function siblingLabel(sibling: ChildAgent): string {
  return sibling.agentName ?? sibling.title ?? sibling.childConversationId;
}

/**
 * Render one `<agent-result>` under the parent's mailbox lock. `waiting_on`
 * then sees every result that reached the parent, also one that a sibling
 * sent at the same moment, so two siblings cannot each name the other.
 */
function renderResultUnderLock(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  sender: ChildAgentSender,
  result: { output: string; status: AgentUpdateStatus },
): RenderInboundText {
  return async (parentInboundMessageIds, messageSenders) =>
    renderResultInput(
      sender,
      result,
      await listUnreportedSiblingAgents(
        app,
        sender.parentConversationId,
        sender.childConversationId,
        listChildMessages(parentInboundMessageIds, messageSenders),
      ),
    );
}

/**
 * Read every child reply and result that reached the parent's mailbox. A
 * sibling whose result is among them has answered.
 */
async function readParentChildMessages(
  parentConversationId: string,
  state: StateAdapter,
): Promise<ChildMessage[]> {
  const work = await getConversationWorkState({
    conversationId: parentConversationId,
    state,
  });
  return listChildMessages(
    work?.execution.inboundMessageIds ?? [],
    work?.execution.messageSenders ?? {},
  );
}

function childAgentLabel(sender: ChildAgentSender): string {
  return sender.agentName ? `Child agent "${sender.agentName}"` : "Child agent";
}

/**
 * Mailbox metadata of a reply or message from a child. It carries the Actor
 * of the child's Turn, so the parent runs with no more authority than that
 * Turn. The author id must match it.
 */
function senderEventMetadata(
  actor: Actor,
  event: EventMailboxMetadata["event"],
): EventMailboxMetadata & { actor: Actor } {
  return { kind: "event", event, actor };
}

function renderMessageInput(sender: ChildAgentSender, text: string): string {
  return withNoReplyReminder(
    sender,
    renderDataTag(
      "agent-message",
      {
        conversation_id: sender.childConversationId,
        name: sender.agentName,
        source: "child_agent",
        title: sender.title,
      },
      "A child agent that you started",
      text.trim(),
      `It may still be working, and its result comes later. If it needs an answer, message it. ${MENTION_USE}`,
    ),
  );
}

/** One message from a child agent to its parent. */
type AgentMessageToParent = {
  actor: Actor;
  messageKey: string;
  nowMs?: number;
  sender: ChildAgentSender;
  text: string;
};

/**
 * The parent's input for one message from a child agent. `sender` names the
 * child, and `actor` is the Actor of the child's Turn. The parent handles
 * the message like a result. Its id comes from `messageKey`.
 */
export function agentMessageToParentInput(
  args: AgentMessageToParent,
): InboundMessage {
  const nowMs = args.nowMs ?? Date.now();
  const senderId = args.sender.childConversationId;
  const inboundMessageId = getAgentMessageId(senderId, args.messageKey);
  const summary = `${childAgentLabel(args.sender)} sent a message.`;
  const metadata = senderEventMetadata(args.actor, {
    eventKey: inboundMessageId,
    eventType: AGENT_MESSAGE_EVENT_TYPE,
    identifier: senderId,
    namespace: CORE_EVENT_NAMESPACE,
    trustedSummary: summary,
  });
  return {
    conversationId: args.sender.parentConversationId,
    createdAtMs: nowMs,
    delivery: "defer",
    inboundMessageId,
    input: {
      authorId: resultAuthorId(args.actor),
      authorIdentityId: SYSTEM_IDENTITY_ID,
      metadata,
      text: renderMessageInput(args.sender, args.text),
    },
    receivedAtMs: nowMs,
    source: "event",
  };
}

/**
 * Append one message from a child agent to its parent mailbox and wake the
 * parent. Repeat calls with the same `messageKey` are safe.
 */
export async function enqueueAgentMessageToParent(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: AgentMessageToParent & {
    queue: ConversationWorkQueue;
    state?: StateAdapter | undefined;
  },
): Promise<void> {
  await enqueueAutomatedInput(app, {
    message: agentMessageToParentInput(args),
    queue: args.queue,
    queueDelayMs: app.config.bot.eventWaitMs,
    state: args.state ?? app.state,
  });
}

/** The status of an update that reaches the starter's mailbox. A wait is a note. */
type StarterUpdateStatus = Exclude<AgentUpdateStatus, "waiting">;

const RESULT_SUMMARIES: Record<StarterUpdateStatus, string> = {
  blocked: "is blocked.",
  done: "finished.",
  failed: "failed.",
  stopped: "was stopped.",
};

const UPDATE_OUTCOMES = {
  blocked: "blocked",
  done: "success",
  failed: "error",
  stopped: "aborted",
} as const satisfies Record<StarterUpdateStatus, SubagentOutcome>;

/** One agent update of a child agent, as its starter gets it. */
type StarterUpdate = {
  actor: Actor;
  messageKey: string;
  nowMs?: number;
  sender: ChildAgentSender;
  /**
   * Whether the child still worked when its Turn ended, as core records at
   * the end. Unset: decided now, as main's update comes before its stop.
   */
  stillWorks?: boolean;
  /** The child Turn that sent the update. */
  turnId: string;
  update: { status: StarterUpdateStatus; text: string };
};

/**
 * Build the starter's input for one agent update, and its text given the
 * starter's open siblings of the sender. A `done` update while the child
 * still works is a message, not its result, and does not count as the
 * child's answer for `waiting_on`.
 */
async function buildStarterUpdate(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  args: StarterUpdate,
  openSiblings: readonly ChildAgent[] = [],
) {
  const nowMs = args.nowMs ?? Date.now();
  const senderId = args.sender.childConversationId;
  const { status } = args.update;
  const inboundMessageId = getAgentReplyMessageId(senderId, args.messageKey);
  const rendered = { output: args.update.text, status };
  const stillWorks =
    status === "done" &&
    (args.stillWorks ?? (await childAgentStillWorks(app, senderId)));
  const metadata = {
    ...senderEventMetadata(args.actor, {
      eventKey: inboundMessageId,
      eventType: AGENT_UPDATE_EVENT_TYPE,
      identifier: senderId,
      namespace: CORE_EVENT_NAMESPACE,
      ...(stillWorks ? undefined : { status }),
      trustedSummary: `${childAgentLabel(args.sender)} ${stillWorks ? "sent a message." : RESULT_SUMMARIES[status]}`,
    }),
    sender: {
      conversationId: senderId,
      turnId: args.turnId,
    } satisfies InboundMessageSender,
  };
  const message: InboundMessage = {
    conversationId: args.sender.parentConversationId,
    createdAtMs: nowMs,
    delivery: "defer",
    inboundMessageId,
    input: {
      authorId: resultAuthorId(args.actor),
      authorIdentityId: SYSTEM_IDENTITY_ID,
      metadata,
      text: stillWorks
        ? renderMessageInput(args.sender, rendered.output)
        : renderResultInput(args.sender, rendered, openSiblings),
    },
    receivedAtMs: nowMs,
    source: "event",
  };
  return { message, rendered, stillWorks };
}

/**
 * Append one agent update of a child agent to its starter's mailbox and
 * wake the starter: what the update reached the parent edge with. A `done`
 * update while the child still works reaches the parent as a message.
 * `sender` names the child, and `actor` is the Actor that the parent's Turn
 * runs as; the parent never runs with more authority than the child's Turn.
 * `messageKey` keys the message, so a repeat call is safe. The child's
 * markers end first.
 */
export async function enqueueStarterUpdate(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: StarterUpdate & {
    queue: ConversationWorkQueue;
    state?: StateAdapter | undefined;
  },
): Promise<void> {
  const senderId = args.sender.childConversationId;
  const { status } = args.update;
  await recordChildAgentEnded(app, senderId, UPDATE_OUTCOMES[status], {
    state: args.state,
  });
  const { message, rendered, stillWorks } = await buildStarterUpdate(app, args);
  await enqueueAutomatedInput(app, {
    message,
    renderText: async (parentInboundMessageIds, messageSenders) =>
      // A stop drops the child's unread replies from the parent's mailbox.
      // One sent before the stop can reach this lock after that drop, so a
      // stopped sender's reply is dropped here. The `stopped` result
      // reports that stop, so it stays.
      status !== "stopped" &&
      (await getConversationStoppedAtMs(app, senderId)) !== undefined
        ? undefined
        : stillWorks
          ? message.input.text
          : await renderResultUnderLock(
              app,
              args.sender,
              rendered,
            )(parentInboundMessageIds, messageSenders),
    queue: args.queue,
    queueDelayMs: app.config.bot.eventWaitMs,
    state: args.state ?? app.state,
  });
}

/**
 * The starter's input for one agent update of a child on the core Turn
 * engine, or undefined when the stopped sender's update is dropped, as
 * main's mailbox drops it. The child's markers end first, as in
 * `enqueueStarterUpdate`. Call it under the parent's child agent lock, so
 * `waiting_on` sees each sibling update that reached the parent.
 */
export async function starterUpdateInput(
  app: Pick<AppContext, "config" | "sql" | "state" | "stores">,
  args: StarterUpdate,
): Promise<InboundMessage | undefined> {
  const senderId = args.sender.childConversationId;
  await recordCoreChildAgentEnded(
    app,
    senderId,
    args.turnId,
    UPDATE_OUTCOMES[args.update.status],
  );
  if (
    args.update.status !== "stopped" &&
    (await getConversationStoppedAtMs(app, senderId)) !== undefined
  ) {
    return undefined;
  }
  const openSiblings = await listUnreportedCoreSiblingAgents(
    app,
    args.sender.parentConversationId,
    senderId,
  );
  return (await buildStarterUpdate(app, args, openSiblings)).message;
}

/**
 * End the work of a child Conversation whose last attempt lost its worker.
 * Its open markers end with `error`. Then the child tells its starter that
 * it failed, as a failed Turn does.
 */
export function createEndStoppedChildWork(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  options: {
    queue: ConversationWorkQueue;
  },
): (
  conversationId: string,
  inboundMessageIds: readonly string[],
) => Promise<void> {
  return async (conversationId, inboundMessageIds) => {
    // The worker gave up on all of the child's input.
    await recordChildAgentEnded(app, conversationId, "error", {
      includeWaiting: true,
    });
    const conversation = await app.stores.conversations.get({ conversationId });
    const sender = await readChildConversationSender(app, conversationId);
    if (!conversation || !sender) {
      return;
    }
    const turns = await listActiveMailboxTurns(app, conversationId);
    // A Turn reports when it records its end, before it acks its input, so
    // a lost worker can follow a result that the parent already has. Its
    // Turn id comes from its record or, before the first save, from its
    // input, which is still pending.
    // `inboundMessageIds` also holds the input of earlier Turns.
    const work = await getConversationWorkState({
      state: app.state,
      conversationId,
    });
    const pending = work?.execution.pendingMessages ?? [];
    const turnIds = new Set([
      ...turns.map((turn) => turn.turnId),
      ...pending.map((message) =>
        buildDeterministicTurnId(message.inboundMessageId),
      ),
    ]);
    if (
      (
        await readParentChildMessages(sender.parentConversationId, app.state)
      ).some(
        (message) =>
          message.sender.conversationId === conversationId &&
          turnIds.has(message.sender.turnId),
      )
    ) {
      return;
    }
    const [turn] = turns;
    await publishAgentUpdate(
      app,
      conversationId,
      {
        type: "turn_failed",
        turnId: turn?.turnId ?? `lost:${inboundMessageIds.at(-1) ?? "input"}`,
      },
      {
        queue: options.queue,
        starter: parentResultActor(
          turn?.actor ?? EVENT_SYSTEM_ACTOR,
          turn?.source?.kind,
        ),
        update: async () => workerLostTurnUpdate(conversation.kind),
      },
    );
  };
}
