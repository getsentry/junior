import type { AppContext } from "@/app/context-types";
import type { StateAdapter } from "chat";
import type { Actor } from "@/chat/actor";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import type { EventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import { EVENT_SYSTEM_ACTOR } from "@/chat/events/actor";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { enqueueAutomatedInput } from "@/threads/session-stop";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import { parentResultActor } from "@/threads/kind-behavior";
import { workerLostTurnUpdate } from "@/threads/turn-update";
import { publishAgentUpdate } from "@/threads/watch-events";
import { buildDeterministicTurnId } from "@/chat/state/turn-id";
import { listActiveMailboxTurns } from "@/chat/task-execution/mailbox-turn";
import type { InboundMessageSender } from "@/chat/task-execution/message-sender";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import {
  getThreadWorkState,
  type InboundMessage,
  type RenderInboundText,
} from "@/chat/task-execution/store";
import { readChildThreadSender } from "./child-input";
import { resultAuthorId } from "./sender-actors";
import { getAgentMessageId, getAgentReplyMessageId } from "./ids";
import { listChildMessages, type ChildMessage } from "./child-message";
import { childAgentStillWorks } from "./store";
import { renderDataTag } from "@/chat/input-tags";
import { leadUpdateWaitMs } from "@/lead/updates";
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

/*
 * TODO(dcramer): Add a `waiting` agent update from a child when it can pause
 * for input or auth instead of failing (#881).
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
    use: sender.parentIsLead
      ? "Check the source before replying if this completes a Request. Answer a child directly when you can. Ask a person only for their decision. End without reply for progress, duplicates, superseded results or a failure that was fixed."
      : resultUse(result.status, openSiblings.length > 0),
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
    "It is missing something. If you can give it, send it to the child agent. If only a person can, such as an approval, ask them and name the exact action, or change the question that you already asked for this block. After they answer, pass the answer to the child agent with that action and tell it to try again. If nobody here can give it, tell people what is missing.",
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

function withNoReplyReminder(sender: ChildAgentSender, input: string): string {
  if (sender.parentIsLead) return input;
  return sender.parentIsRoot ? `${input}\n${NO_REPLY_REMINDER}` : input;
}

function siblingLabel(sibling: ChildAgent): string {
  return sibling.agentName ?? sibling.title ?? sibling.childConversationId;
}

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

async function readParentChildMessages(
  parentThreadId: string,
  state: StateAdapter,
): Promise<ChildMessage[]> {
  const work = await getThreadWorkState({
    conversationId: parentThreadId,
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
        thread_id: sender.childConversationId,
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

type AgentMessageToParent = {
  actor: Actor;
  messageKey: string;
  nowMs?: number;
  sender: ChildAgentSender;
  text: string;
};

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
      metadata: {
        ...metadata,
        ...(args.sender.parentIsLead ? { leadUpdate: true } : undefined),
      },
      text: renderMessageInput(args.sender, args.text),
    },
    receivedAtMs: nowMs,
    source: "event",
  };
}

export async function enqueueAgentMessageToParent(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: AgentMessageToParent & {
    queue: ThreadWorkQueue;
    state?: StateAdapter | undefined;
  },
): Promise<void> {
  await enqueueAutomatedInput(app, {
    message: agentMessageToParentInput(args),
    queue: args.queue,
    queueDelayMs: args.sender.parentIsLead
      ? leadUpdateWaitMs(app.config.bot.eventWaitMs)
      : app.config.bot.eventWaitMs,
    state: args.state ?? app.state,
  });
}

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

type StarterUpdate = {
  actor: Actor;
  messageKey: string;
  nowMs?: number;
  sender: ChildAgentSender;
  stillWorks?: boolean;
  turnId: string;
  update: { status: StarterUpdateStatus; text: string };
};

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
    ...(args.sender.parentIsLead ? { leadUpdate: true } : undefined),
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

export async function enqueueStarterUpdate(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: StarterUpdate & {
    queue: ThreadWorkQueue;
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
      status !== "stopped" &&
      (await getThreadStoppedAtMs(app, senderId)) !== undefined
        ? undefined
        : stillWorks
          ? message.input.text
          : await renderResultUnderLock(
              app,
              args.sender,
              rendered,
            )(parentInboundMessageIds, messageSenders),
    queue: args.queue,
    queueDelayMs: args.sender.parentIsLead
      ? leadUpdateWaitMs(app.config.bot.eventWaitMs)
      : app.config.bot.eventWaitMs,
    state: args.state ?? app.state,
  });
}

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
    (await getThreadStoppedAtMs(app, senderId)) !== undefined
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

export function createEndStoppedChildWork(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  options: {
    queue: ThreadWorkQueue;
  },
): (threadId: string, inboundMessageIds: readonly string[]) => Promise<void> {
  return async (threadId, inboundMessageIds) => {
    await recordChildAgentEnded(app, threadId, "error", {
      includeWaiting: true,
    });
    const thread = await app.stores.conversations.get({
      conversationId: threadId,
    });
    const sender = await readChildThreadSender(app, threadId);
    if (!thread || !sender) {
      return;
    }
    const turns = await listActiveMailboxTurns(app, threadId);
    const work = await getThreadWorkState({
      state: app.state,
      conversationId: threadId,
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
          message.sender.conversationId === threadId &&
          turnIds.has(message.sender.turnId),
      )
    ) {
      return;
    }
    const [turn] = turns;
    await publishAgentUpdate(
      app,
      threadId,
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
        update: async () => workerLostTurnUpdate(thread.kind),
      },
    );
  };
}
