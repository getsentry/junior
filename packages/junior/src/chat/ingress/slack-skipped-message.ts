import type { AppContext } from "@/app/context-types";
import type { Message } from "chat";
import { appendThreadMessages } from "@/threads/messages";
import { recordSkippedThreadMessage } from "@/chat/runtime/thread-message";
import { slackMentionedUserIds } from "@/chat/slack-format/mention";
import { saveSlackUserNames } from "@/chat/slack/user";
import { listSlackFiles } from "@/chat/slack/attachments";
import { parseContent } from "@/chat/slack-format/message/content";
import { coerceThreadState } from "@/chat/state/thread";

export async function saveSkippedSlackMessage(
  app: Pick<
    AppContext,
    "attachmentStorage" | "config" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    teamId?: string | undefined;
    threadId: string;
    message: Message;
    skippedReason: string;
  },
): Promise<void> {
  const { text } = parseContent(args.message);
  if (args.teamId) {
    await saveSlackUserNames(app, args.teamId, slackMentionedUserIds(text));
  }
  const thread = coerceThreadState(undefined);
  recordSkippedThreadMessage({
    conversation: thread,
    message: args.message,
    skippedReason: args.skippedReason,
    text,
  });
  await appendThreadMessages(app.stores.events, {
    conversation: thread,
    threadId: args.threadId,
  });
  await listSlackFiles(app, args.threadId, args.message.attachments);
}
