// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. The thread's Messages are main's transcript, and the
// thread-context block reads them. A provider default that ingress answers
// starts no Turn, so its request and answer are only there.
import type { Message } from "chat";
import type { AppContext } from "@/app/context-types";
import { projectConversationMessages } from "@/chat/conversations/message-projection";
import { appendConversationMessages } from "@/chat/conversations/messages";
import { toConversationMessage } from "@/chat/runtime/conversation-message";
import {
  normalizeConversationText,
  upsertConversationMessage,
} from "@/chat/services/conversation-memory";
import { coerceThreadConversationState } from "@/chat/state/conversation";
import {
  buildDeterministicAssistantMessageId,
  buildDeterministicTurnId,
} from "@/chat/state/turn-id";

/** Whether the Conversation's Messages hold the request already. */
export async function compat__hasProviderDefaultRequest(
  app: Pick<AppContext, "stores">,
  conversationId: string,
  request: Message,
): Promise<boolean> {
  const history = await app.stores.events.loadMessageHistory(conversationId);
  return projectConversationMessages(history).some(
    ({ id }) => id === request.id,
  );
}

/**
 * Saves the request as a handled Message and the answer after it, with the
 * ids that main's Slack Turn gives them.
 */
export async function compat__saveProviderDefaultAnswer(
  app: Pick<AppContext, "config" | "stores">,
  args: {
    conversationId: string;
    request: Message;
    requestText: string;
    answerText: string;
  },
): Promise<void> {
  const conversation = coerceThreadConversationState(undefined);
  const request = toConversationMessage({
    entry: args.request,
    explicitMention: Boolean(args.request.isMention),
    text: args.requestText,
  });
  upsertConversationMessage(conversation, {
    ...request,
    meta: { ...request.meta, replied: true },
  });
  upsertConversationMessage(conversation, {
    id: buildDeterministicAssistantMessageId(
      buildDeterministicTurnId(args.request.id),
    ),
    role: "assistant",
    text: normalizeConversationText(args.answerText),
    createdAtMs: Date.now(),
    author: { userName: app.config.bot.userName, isBot: true },
    meta: { replied: true, source: "slack" },
  });
  await appendConversationMessages(app.stores.events, {
    conversation,
    conversationId: args.conversationId,
  });
}
