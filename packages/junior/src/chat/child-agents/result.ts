import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { Actor } from "@/chat/actor";
import { SYSTEM_IDENTITY_ID } from "@/chat/identities/actor";
import type { EventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { enqueueAutomatedInput } from "@/turn-inputs/inbound-append";
import { getThreadStoppedAtMs } from "@/threads/stop-state";
import type { InboundMessageSender } from "@/turn-records/message-sender";
import { type InboundMessage } from "@/turn-inputs/inbound-message";
import { resultAuthorId } from "@/turn-inputs/sender-actors";
import { getAgentMessageId, getAgentReplyMessageId } from "./ids";
import { childAgentStillWorks } from "./store";
import { escapeTagText } from "@sentry/junior-plugin-api";
import { listWatches } from "@/chat/events/store";
import { renderDataTag } from "@/chat/input-tags";
import { labelMentions } from "@/chat/identities/mentions";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import { listUnreportedCoreSiblingAgents } from "./list";
import { recordCoreChildAgentEnded, type SubagentOutcome } from "./markers";
import {
  AGENT_MESSAGE_EVENT_TYPE,
  AGENT_UPDATE_EVENT_TYPE,
} from "@/chat/events/agent-event-type";
import { renderAgentResult } from "./agent-update";
import type { AgentUpdateStatus } from "@/threads/turn-update";
import type { ChildAgentSender } from "@/threads/sql/child-agents";
import type { ChildAgent } from "@/threads/sql/child-agents";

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
    threadId: sender.childThreadId,
    name: sender.agentName,
    source: "child_agent",
    title: sender.title,
    update: { status: result.status, text: result.output },
    use: resultUse(result.status, openSiblings.length > 0),
    waitingOn: openSiblings.length
      ? openSiblings.map(siblingLabel).join(", ")
      : undefined,
  });
  return result.status === "done"
    ? withNoReplyReminder(sender, agentResult)
    : agentResult;
}

const MENTION_USE =
  'It names people by their Slack mention, with the name after `|` when the runtime knows it. Do not guess a name for a mention without one. Write to a person that it names as "you", not in the third person.';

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
  return sender.parentIsRoot ? `${input}\n${NO_REPLY_REMINDER}` : input;
}

function siblingLabel(sibling: ChildAgent): string {
  return sibling.agentName ?? sibling.title ?? sibling.childThreadId;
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

const MESSAGE_USE =
  "It may still be working, and its result comes later. If it needs an answer, message it.";

function watchingUse(labels: readonly string[]): string {
  const watches = labels.map((label) => `"${label}"`).join(", ");
  return `It still works on this and acts on the Events of its ${labels.length > 1 ? "Watches" : "Watch"} ${watches}. Message it only to answer it or to give it new work.`;
}

function renderMessageInput(
  sender: ChildAgentSender,
  text: string,
  watchLabels: readonly string[] = [],
): string {
  return withNoReplyReminder(
    sender,
    renderDataTag(
      "agent-message",
      {
        thread_id: sender.childThreadId,
        name: sender.agentName,
        source: "child_agent",
        title: sender.title,
      },
      "A child agent that you started",
      text.trim(),
      `${watchLabels.length ? watchingUse(watchLabels) : MESSAGE_USE} ${MENTION_USE}`,
    ),
  );
}

async function listWatchLabels(
  app: Pick<BaseContext, "state">,
  threadId: string,
): Promise<string[]> {
  const watches = await listWatches(app, { threadId });
  const labels = watches.map((watch) =>
    escapeTagText(watch.label.replace(/\s+/g, " ").trim()),
  );
  return [...new Set(labels)];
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
  const senderId = args.sender.childThreadId;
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
    threadId: args.sender.parentThreadId,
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
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  args: StarterUpdate,
  openSiblings: readonly ChildAgent[] = [],
) {
  const nowMs = args.nowMs ?? Date.now();
  const senderId = args.sender.childThreadId;
  const { status } = args.update;
  const inboundMessageId = getAgentReplyMessageId(senderId, args.messageKey);
  const rendered = {
    output: await labelMentions(app.sql, args.update.text),
    status,
  };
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
      threadId: senderId,
      turnId: args.turnId,
    } satisfies InboundMessageSender,
  };
  const message: InboundMessage = {
    threadId: args.sender.parentThreadId,
    createdAtMs: nowMs,
    delivery: "defer",
    inboundMessageId,
    input: {
      authorId: resultAuthorId(args.actor),
      authorIdentityId: SYSTEM_IDENTITY_ID,
      metadata,
      text: stillWorks
        ? renderMessageInput(
            args.sender,
            rendered.output,
            await listWatchLabels(app, senderId),
          )
        : renderResultInput(args.sender, rendered, openSiblings),
    },
    receivedAtMs: nowMs,
    source: "event",
  };
  return { message, rendered, stillWorks };
}

export async function enqueueStarterUpdate(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins">,
  args: StarterUpdate,
): Promise<void> {
  const { message } = await buildStarterUpdate(app, args);
  await enqueueAutomatedInput(app, { message });
}

export async function starterUpdateInput(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores">,
  args: StarterUpdate,
): Promise<InboundMessage | undefined> {
  const senderId = args.sender.childThreadId;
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
    args.sender.parentThreadId,
    senderId,
  );
  return (await buildStarterUpdate(app, args, openSiblings)).message;
}
