import { EVENT_MESSAGE_AUTHOR } from "@/chat/events/actor";
import { eventBatchMessageMeta } from "@/chat/events/notification";
import type { InboundMessage } from "@/turn-steps/inbound-message";
import {
  compat__visibleMessage,
  type CompatVisibleMessage,
} from "./compat__input-message";

export function compat__eventMessage(
  message: InboundMessage,
): CompatVisibleMessage {
  return compat__visibleMessage({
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
