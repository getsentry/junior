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

export type AgentMessageDelivery =
  | "delivered"
  | "noted"
  | "queued"
  | "refused"
  | "sending";

export type AgentMessage = {
  actor?: ActorIdentity | undefined;
  threadId?: string | undefined;
  delivery?: AgentMessageDelivery | undefined;
  direction: "received" | "sent";
  reason?: string | undefined;
  text?: string | undefined;
  to?: string | undefined;
};

const MESSAGE_AGENT_TOOL_NAME = "messageAgent";
const PARENT_AGENT_TARGET = "parent";

const messageAgentInputSchema = z.object({
  text: z.string(),
  to: z.string().min(1),
});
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

export function isAgentMessageTool(name: string | undefined): boolean {
  return name === MESSAGE_AGENT_TOOL_NAME;
}

export function isSentAgentMessage(part: TranscriptViewToolCallPart): boolean {
  return sentAgentMessage(part) !== undefined;
}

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

export function isReceivedAgentMessage(
  message: TranscriptViewMessage,
): boolean {
  return receivedAgentMessage(message) !== undefined;
}

export function receivedAgentMessage(
  message: ReceivedMessage,
): AgentMessage | undefined {
  if (message.role !== "user") return undefined;
  const text = message.parts.find((part) => part.type === "text")?.text;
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

function agentMessageInputText(text: string): string {
  const body = readTag(text, "agent-message");
  if (body === undefined) return text;
  return unescapeTagText(body.split("\n").slice(1).join("\n"));
}

export function agentMessageThreadTitle(
  conversation: Pick<ThreadTranscript, "agentTree" | "events">,
  message: Pick<AgentMessage, "threadId" | "delivery" | "to">,
): string {
  const ids = [message.threadId, message.to].filter(Boolean);
  const ancestor = conversation.agentTree?.find((node) =>
    ids.includes(node.threadId),
  );
  if (ancestor) return ancestor.label;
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

const THREAD_ID = /^[a-z][a-z_-]*:\S/;

function refusalReason(output: string, to: string): string | undefined {
  const sentence = output.split(/\.(?:\s|$)/, 1)[0]?.trim();
  if (!sentence) return undefined;
  const subject = `"${to}" is `;
  const rest = sentence.startsWith(subject)
    ? sentence.slice(subject.length)
    : sentence;
  return `${rest.charAt(0).toUpperCase()}${rest.slice(1)}.`;
}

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
