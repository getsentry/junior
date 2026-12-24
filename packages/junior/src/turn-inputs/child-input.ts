import type { BaseContext } from "@/base-context";
import { CORE_EVENT_NAMESPACE } from "@/chat/events/catalog";
import { isEventMailboxMetadata } from "@/chat/events/mailbox-metadata";
import type { InboundMessage } from "@/turn-inputs/inbound-message";
import {
  AGENT_MESSAGE_EVENT_TYPE,
  isAgentUpdateEventType,
} from "@/chat/events/agent-event-type";
import {
  readChildThreadSender,
  type ChildAgentSender,
} from "@/threads/sql/child-agents";

type ChildAgentInput = {
  kind: "message" | "reply";
  senderId: string;
};

function childAgentInputKind(
  namespace: string | undefined,
  eventType: string | undefined,
  watchId: string | undefined,
): ChildAgentInput["kind"] | undefined {
  if (namespace !== CORE_EVENT_NAMESPACE || !eventType) {
    return undefined;
  }
  if (eventType === AGENT_MESSAGE_EVENT_TYPE) {
    return "message";
  }
  return isAgentUpdateEventType(eventType) && watchId === undefined
    ? "reply"
    : undefined;
}

export function childAgentInput(
  message: InboundMessage,
): ChildAgentInput | undefined {
  const metadata = message.input.metadata;
  if (!isEventMailboxMetadata(metadata)) {
    return undefined;
  }
  const kind = childAgentInputKind(
    metadata.event.namespace,
    metadata.event.eventType,
    metadata.event.subscriptionId,
  );
  return kind ? { kind, senderId: metadata.event.identifier } : undefined;
}

export async function getChildAgentInputSender(
  app: Pick<BaseContext, "sql">,
  message: InboundMessage,
  input: ChildAgentInput,
): Promise<ChildAgentSender | undefined> {
  const sender = await readChildThreadSender(app, input.senderId);
  return sender?.parentThreadId === message.threadId ? sender : undefined;
}
