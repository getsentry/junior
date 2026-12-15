import type { AppContext } from "@/app/context-types";
import { appendThreadMessages } from "@/threads/messages";
import type { ThreadState } from "@/chat/state/thread";

export async function compat__saveVisionMessages(
  app: AppContext,
  threadId: string,
  thread: ThreadState,
): Promise<void> {
  await appendThreadMessages(app.stores.events, {
    conversation: thread,
    conversationId: threadId,
  });
}
