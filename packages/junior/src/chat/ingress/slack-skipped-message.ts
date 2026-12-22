import type { AppContext } from "@/app/context-types";
import type { Message } from "chat";
import { appendThreadMessages } from "@/threads/messages";
import { recordSkippedThreadMessage } from "@/chat/runtime/thread-message";
import { listSlackFiles } from "@/chat/slack/attachments";
import { parseContent } from "@/chat/slack/message/content";
import { coerceThreadState } from "@/chat/state/thread";

export async function saveSkippedSlackMessage(
  app: Pick<AppContext, "attachmentStorage" | "sql" | "stores">,
  args: {
    threadId: string;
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
    threadId: args.threadId,
  });
  await listSlackFiles(app, args.threadId, args.message.attachments);
}
