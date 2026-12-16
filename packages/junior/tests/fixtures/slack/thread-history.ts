import { appendThreadMessages } from "@/threads/messages";
import type { AppContext } from "@/app/context-types";
import {
  coerceThreadState,
  type ThreadMessage,
  type ThreadMessageMeta,
} from "@/chat/state/thread";

export interface ThreadHistoryMessage {
  from?: string;
  id?: string;
  isBot?: boolean;
  meta?: ThreadMessageMeta;
  text: string;
}

export async function saveThreadHistory(
  app: Pick<AppContext, "stores">,
  conversationId: string,
  messages: ThreadHistoryMessage[],
): Promise<void> {
  const nowMs = Date.now();
  const conversation = coerceThreadState(undefined);
  conversation.messages = messages.map((message, index): ThreadMessage => ({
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
  }));
  await appendThreadMessages(app.stores.events, {
    conversation,
    conversationId,
  });
}
