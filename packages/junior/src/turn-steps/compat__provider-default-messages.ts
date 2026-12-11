// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. The thread's Messages are main's transcript, and the
// thread-context block reads them. A provider default that ingress answers
// starts no Turn, so its request and answer are only there.
import type { Message } from "chat";
import type { AppContext } from "@/app/context-types";
import { appendThreadMessages } from "@/threads/messages";
import { toThreadMessage } from "@/chat/runtime/thread-message";
import {
  normalizeThreadText,
  upsertThreadMessage,
} from "@/chat/services/thread-memory";
import { coerceThreadState } from "@/chat/state/thread";
import {
  buildDeterministicAssistantMessageId,
  buildDeterministicTurnId,
} from "@/chat/state/turn-id";

/** Whether the Conversation's Messages hold the message as handled. */
export async function compat__isMessageHandled(
  app: Pick<AppContext, "stores">,
  conversationId: string,
  messageId: string,
): Promise<boolean> {
  return (
    (await app.stores.events.loadByIdempotencyKey(
      conversationId,
      `message:${messageId}:handled`,
    )) !== undefined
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
    explicitMention: boolean;
    requestText: string;
    answerText: string;
  },
): Promise<void> {
  const conversation = coerceThreadState(undefined);
  const request = toThreadMessage({
    entry: args.request,
    explicitMention: args.explicitMention,
    text: args.requestText,
  });
  upsertThreadMessage(conversation, {
    ...request,
    meta: { ...request.meta, replied: true },
  });
  upsertThreadMessage(conversation, {
    id: buildDeterministicAssistantMessageId(
      buildDeterministicTurnId(args.request.id),
    ),
    role: "assistant",
    text: normalizeThreadText(args.answerText),
    createdAtMs: Date.now(),
    author: { userName: app.config.bot.name, isBot: true },
    meta: { replied: true, source: "slack" },
  });
  await appendThreadMessages(app.stores.events, {
    conversation,
    conversationId: args.conversationId,
  });
}
