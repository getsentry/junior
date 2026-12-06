// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. The dashboard shows an Event input's visible message
// as an Event row from its meta. Ingress loads this file only for Events.
import { toStoredConversationMessage } from "@/chat/conversations/messages";
import { STOPPED_CONVERSATION_SKIP_REASON } from "@/chat/conversations/held-input";
import { EVENT_MESSAGE_AUTHOR } from "@/chat/events/actor";
import { eventBatchMessageMeta } from "@/chat/events/notification";
import type { InboundMessage } from "@/chat/task-execution/state";

/**
 * Compat: main's visible message meta for one Event input, as its Event Turn
 * saves the Message of a batch that holds only this input.
 */
export function compat__eventMessageMeta(
  message: InboundMessage,
): Record<string, unknown> | undefined {
  return toStoredConversationMessage({
    id: message.inboundMessageId,
    role: "user",
    text: message.input.text,
    createdAtMs: message.createdAtMs,
    author: EVENT_MESSAGE_AUTHOR,
    meta: {
      explicitMention: true,
      replied: false,
      ...eventBatchMessageMeta([message]),
    },
  }).meta;
}

/**
 * Compat: main's meta of the skipped message that saves this Event input
 * when a stop or the limit holds it (chat/conversations/session-stop.ts:
 * saveHeldInput), as for a held batch of only this input.
 */
export function compat__heldEventMessageMeta(
  message: InboundMessage,
): Record<string, unknown> | undefined {
  return toStoredConversationMessage({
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
