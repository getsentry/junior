// The thread's Messages are main's transcript, and the thread-context block
// reads their image file ids. Core writes them only while main's Messages
// hold the thread.
import type { AppContext } from "@/app/context-types";
import { appendThreadMessages } from "@/threads/messages";
import type { ThreadState } from "@/chat/state/thread";

/** Saves the image file ids that vision set on the thread's Messages. */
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
