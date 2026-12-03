import { appendConversationMessages } from "@/chat/conversations/messages";
import type { AppContext } from "@/app/context-types";
import {
  coerceThreadConversationState,
  type ConversationMessage,
  type ConversationMessageMeta,
} from "@/chat/state/conversation";

/** One stored thread message, as Turns and Slack ingress save them. */
export interface ThreadHistoryMessage {
  /** Slack user id of a person or bot. Omit for Junior's reply. */
  from?: string;
  /** The Slack message id, for a message that a Turn took from the mailbox. */
  id?: string;
  isBot?: boolean;
  meta?: ConversationMessageMeta;
  text: string;
}

/**
 * Save thread messages in order, as earlier Turns and skipped Slack messages
 * do. `meta.explicitMention` marks a mention, and `meta.replied` a Turn input
 * that Junior answered.
 */
export async function saveThreadHistory(
  app: Pick<AppContext, "stores">,
  conversationId: string,
  messages: ThreadHistoryMessage[],
): Promise<void> {
  const nowMs = Date.now();
  const conversation = coerceThreadConversationState(undefined);
  conversation.messages = messages.map(
    (message, index): ConversationMessage => ({
      id: message.id ?? `history-${nowMs}-${index}`,
      role: message.from ? "user" : "assistant",
      text: message.text,
      createdAtMs: nowMs + index,
      ...(message.from
        ? {
            author: {
              userId: message.from,
              ...(message.isBot ? { isBot: true } : undefined),
            },
          }
        : undefined),
      ...(message.meta ? { meta: message.meta } : undefined),
    }),
  );
  await appendConversationMessages(app.stores.events, {
    conversation,
    conversationId,
  });
}
