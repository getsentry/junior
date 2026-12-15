import type { AppContext } from "@/app/context-types";
import type { Message } from "chat";
import { appendThreadMessages } from "@/threads/messages";
import { recordSkippedThreadMessage } from "@/chat/runtime/thread-message";
import { parseContent } from "@/chat/slack/message/content";
import { coerceThreadState } from "@/chat/state/thread";

export async function saveSkippedSlackMessage(
  app: Pick<AppContext, "stores">,
  args: {
    conversationId: string;
    message: Message;
    skippedReason: string;
  },
): Promise<void> {
  const thread = coerceThreadState(undefined);
  recordSkippedThreadMessage({
    conversation: thread,
    message: args.message,
    skippedReason: args.skippedReason,
    text: parseContent(args.message).text,
  });
  await appendThreadMessages(app.stores.events, {
    conversation: thread,
    conversationId: args.conversationId,
  });
}
