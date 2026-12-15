import type {
  InboundMessageSender,
  InboundMessageSenders,
} from "@/chat/task-execution/message-sender";

export type ChildMessage = {
  inboundMessageId: string;
  sender: InboundMessageSender;
};

export function listChildMessages(
  inboundMessageIds: readonly string[],
  messageSenders: Readonly<InboundMessageSenders>,
): ChildMessage[] {
  return inboundMessageIds.flatMap((inboundMessageId) => {
    const sender = messageSenders[inboundMessageId];
    return sender ? [{ inboundMessageId, sender }] : [];
  });
}
