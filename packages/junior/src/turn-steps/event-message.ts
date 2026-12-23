import { EVENT_MESSAGE_AUTHOR } from "@/chat/events/actor";
import { eventBatchMessageMeta } from "@/chat/events/delivery/notification";
import type { InboundMessage } from "@/turn-steps/inbound-message";
import type { VisibleMessage } from "./input-message";
import { toVisibleMessage } from "./visible-message";

export function eventVisibleMessage(message: InboundMessage): VisibleMessage {
  return toVisibleMessage({
    id: message.inboundMessageId,
    role: "user",
    text: message.input.text,
    createdAtMs: message.createdAtMs,
    author: EVENT_MESSAGE_AUTHOR,
    ...(message.input.authorIdentityId
      ? { authorIdentityId: message.input.authorIdentityId }
      : undefined),
    meta: {
      explicitMention: true,
      replied: false,
      ...eventBatchMessageMeta([message]),
    },
  });
}
