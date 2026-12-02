// The thread's Messages are main's transcript, and the thread-context block
// reads their image file ids. Core writes them only while main's Messages
// hold the thread.
import type { AppContext } from "@/app/context-types";
import { appendConversationMessages } from "@/chat/conversations/messages";
import type { ThreadConversationState } from "@/chat/state/conversation";

/** Saves the image file ids that vision set on the thread's Messages. */
export async function compat__saveVisionMessages(
  app: AppContext,
  conversationId: string,
  conversation: ThreadConversationState,
): Promise<void> {
  await appendConversationMessages(app.stores.events, {
    conversation,
    conversationId,
  });
}
