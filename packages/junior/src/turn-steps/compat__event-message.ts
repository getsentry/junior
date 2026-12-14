import { toStoredThreadMessage } from "@/threads/messages";
import { STOPPED_CONVERSATION_SKIP_REASON } from "@/threads/held-input";
import { EVENT_MESSAGE_AUTHOR } from "@/chat/events/actor";
import { eventBatchMessageMeta } from "@/chat/events/notification";
import type { InboundMessage } from "@/chat/task-execution/state";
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

export function compat__heldEventMessageMeta(
  message: InboundMessage,
): Record<string, unknown> | undefined {
  return toStoredThreadMessage({
    id: message.inboundMessageId,
    role: "user",
    text: message.input.text,
    createdAtMs: message.createdAtMs,
    meta: {
      replied: false,
      skippedReason: STOPPED_CONVERSATION_SKIP_REASON,
      ...eventBatchMessageMeta([message]),
    },
  }).meta;
}
