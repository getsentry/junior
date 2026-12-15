import { readTag, unescapeTagText } from "@sentry/junior-plugin-api";
import {
  isAgentMessageEventType,
  type ActorIdentity,
  type AgentMessagePeer,
} from "@sentry/junior/api/schema";
import * as z from "zod";

import type {
  ThreadTranscript,
  TranscriptViewMessage,
  TranscriptViewToolCallPart,
} from "../types";

/**
 * What happened to a sent message. `delivered`: the target started work on
 * it. `queued`: the target reads it at its next step or after its current
 * work. `noted`: the target is stopped, so it got the message as a
 * Conversation note and started no work. `refused`: the tool call failed,
 * such as for a target that this agent cannot message.
 */
export type AgentMessageDelivery =
  | "delivered"
  | "noted"
  | "queued"
  | "refused"
  | "sending";

/** One message between two agents, as the transcript row shows it. */
export type AgentMessage = {
  /** The person whose Turn sent a received message from another tree. */
  actor?: ActorIdentity | undefined;
  /** The other Conversation: the target of a sent message, or the sender. */
  threadId?: string | undefined;
  delivery?: AgentMessageDelivery | undefined;
  direction: "received" | "sent";
  /** Why a refused message did not go, in the words meant for a person. */
  reason?: string | undefined;
  /** Absent when the viewer cannot read the message. */
  text?: string | undefined;
  /** The `to` of a sent message, such as `parent` or a child agent name. */
  to?: string | undefined;
};

const MESSAGE_AGENT_TOOL_NAME = "messageAgent";
const PARENT_AGENT_TARGET = "parent";

const messageAgentInputSchema = z.object({
  text: z.string(),
  to: z.string().min(1),
});
// Calls stored before the Thread rename return `conversation_id`.
const messageAgentOutputSchema = z.object({
  thread_id: z.string().min(1).optional(),
  conversation_id: z.string().min(1).optional(),
  delivery: z.enum(["started", "queued", "noted"]),
});

const deliveryByToolResult = {
  noted: "noted",
  queued: "queued",
  started: "delivered",
} as const satisfies Record<string, AgentMessageDelivery>;

/**
 * True for a tool that sends a message to another agent. Its call shows as
 * a message row, never as a child's card.
 */
export function isAgentMessageTool(name: string | undefined): boolean {
  return name === MESSAGE_AGENT_TOOL_NAME;
}

/** True for a `messageAgent` call whose arguments the viewer can read. */
export function isSentAgentMessage(part: TranscriptViewToolCallPart): boolean {
  return sentAgentMessage(part) !== undefined;
}

/**
 * Read a `messageAgent` call as a sent message. Returns undefined for other
 * tools and for a call whose arguments the transcript hides, which then
 * shows as a tool call.
 */
export function sentAgentMessage(
  part: TranscriptViewToolCallPart,
): AgentMessage | undefined {
  if (!isAgentMessageTool(part.name)) return undefined;
  const input = messageAgentInputSchema.safeParse(part.input);
  if (!input.success) return undefined;
  const output =
    part.status === "completed" ? messageAgentOutput(part.output) : undefined;
  return {
    threadId: output?.thread_id ?? output?.conversation_id,
    delivery:
      part.status === "running"
        ? "sending"
        : part.status === "error"
          ? "refused"
          : output && deliveryByToolResult[output.delivery],
    direction: "sent",
    ...(part.status === "error" && typeof part.output === "string"
      ? { reason: refusalReason(part.output, input.data.to) }
      : undefined),
    text: input.data.text,
    to: input.data.to,
  };
}

type ReceivedMessage = Pick<
  TranscriptViewMessage,
  | "agentMessagePeers"
  | "eventIdentifier"
  | "eventType"
  | "fromParentAgent"
  | "parts"
  | "role"
>;

/** True for a message that another agent sent to this Conversation. */
export function isReceivedAgentMessage(
  message: TranscriptViewMessage,
): boolean {
  return receivedAgentMessage(message) !== undefined;
}

/**
 * Read a message that another agent sent to this Conversation: a Parent
 * message, including a child's first task, a child agent's message to its
 * parent, or a message from another top-level agent. Returns undefined for
 * other messages.
 */
export function receivedAgentMessage(
  message: ReceivedMessage,
): AgentMessage | undefined {
  if (message.role !== "user") return undefined;
  const text = message.parts.find((part) => part.type === "text")?.text;
  // A Watch Event that reaches a child is not a Parent message.
  if (message.fromParentAgent && !message.eventType) {
    return {
      direction: "received",
      text,
      to: PARENT_AGENT_TARGET,
    };
  }
  if (!message.eventType || !isAgentMessageEventType(message.eventType)) {
    return undefined;
  }
  const actor = message.agentMessagePeers?.find(
    (peer) => peer.threadId === message.eventIdentifier,
  )?.actor;
  return {
    ...(actor ? { actor } : undefined),
    threadId: message.eventIdentifier,
    direction: "received",
    text: text === undefined ? undefined : agentMessageInputText(text),
  };
}

// The API's record of a Conversation outside this tree that a loaded agent
// message names, with its current title.
function agentMessagePeer(
  conversation: Pick<ThreadTranscript, "events">,
  threadId: string | undefined,
): AgentMessagePeer | undefined {
  if (!threadId) return undefined;
  for (const event of conversation.events) {
    const peer = event.agentMessagePeers?.find(
      (candidate) => candidate.threadId === threadId,
    );
    if (peer) return peer;
  }
  return undefined;
}

/**
 * Return the words of a received message without the `<agent-message>` tag
 * that core writes around them for the model. The first body line says who
 * wrote it. Other text stays as stored.
 */
function agentMessageInputText(text: string): string {
  const body = readTag(text, "agent-message");
  if (body === undefined) return text;
  return unescapeTagText(body.split("\n").slice(1).join("\n"));
}

/**
 * Name the other Conversation of a message: the agent tree above it, the
 * API's peer, or a child agent by id or by the name that `to` can use. The
 * viewer can read each, so no title leaks. A refused message names its `to`
 * unless it is a Conversation id. Otherwise a neutral label does.
 */
export function agentMessageThreadTitle(
  conversation: Pick<ThreadTranscript, "agentTree" | "events">,
  message: Pick<AgentMessage, "threadId" | "delivery" | "to">,
): string {
  const ids = [message.threadId, message.to].filter(Boolean);
  const ancestor = conversation.agentTree?.find((node) =>
    ids.includes(node.threadId),
  );
  if (ancestor) return ancestor.label;
  // The tree ends with this Conversation, so its parent is the node before.
  // A message to `parent` has no target id until its result arrives.
  const parent =
    message.to === PARENT_AGENT_TARGET
      ? conversation.agentTree?.at(-2)
      : undefined;
  if (parent) return parent.label;
  const peer = agentMessagePeer(conversation, message.threadId ?? message.to);
  if (peer) return peer.title;
  for (const event of conversation.events) {
    const data = event.data;
    if (data.type !== "subagent") continue;
    const named = message.to !== undefined && data.agentName === message.to;
    if (!named && !ids.includes(data.childThreadId)) continue;
    const title = data.title ?? data.agentName;
    if (title) return title;
  }
  if (
    message.delivery === "refused" &&
    message.to &&
    !THREAD_ID.test(message.to)
  ) {
    return message.to;
  }
  return "Thread";
}

// A `to` that names a top-level agent is its Conversation id, such as
// `slack:C123:1700000000.000100`, which is no title to show.
const THREAD_ID = /^[a-z][a-z_-]*:\S/;

/**
 * Keep the part of a refused message's tool error that is for a person: its
 * first sentence, without the target that the row already names. The rest
 * tells the model what to do next.
 */
function refusalReason(output: string, to: string): string | undefined {
  const sentence = output.split(/\.(?:\s|$)/, 1)[0]?.trim();
  if (!sentence) return undefined;
  const subject = `"${to}" is `;
  const rest = sentence.startsWith(subject)
    ? sentence.slice(subject.length)
    : sentence;
  return `${rest.charAt(0).toUpperCase()}${rest.slice(1)}.`;
}

/** Read a `messageAgent` result, which can be JSON text. */
function messageAgentOutput(
  output: unknown,
): z.infer<typeof messageAgentOutputSchema> | undefined {
  let value = output;
  if (typeof output === "string") {
    try {
      value = JSON.parse(output);
    } catch {
      return undefined;
    }
  }
  return messageAgentOutputSchema.safeParse(value).data;
}
