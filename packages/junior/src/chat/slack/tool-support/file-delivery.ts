import type { AppContext } from "@/app/context-types";
import { isThreadDeliveryPaused } from "@/threads/delivery-pause";
import { uploadFilesToThread } from "@/chat/slack/outbound";
import type { SlackPostTarget } from "@/chat/slack/tool-support/context";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { FileDelivery } from "@/chat/tool-support/send-files";

export function slackFileDelivery(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  context: SlackPostTarget,
  threadId: string,
  storesFiles: boolean,
): FileDelivery {
  const channelId = context.locationChannelId;
  const threadTs = context.threadTs ?? context.messageTs;
  return {
    key: `${channelId}:${threadTs ?? ""}`,
    async send(files) {
      if (context.answersInThread) {
        if (!storesFiles) {
          throw new ToolInputError(
            "This Turn answers only in the conversation, and the conversation cannot store files. No change to the call can fix this in this Turn.",
          );
        }
        return;
      }
      if (await isThreadDeliveryPaused(app, threadId)) {
        if (!storesFiles) {
          throw new ToolInputError(
            "This conversation is detached from Slack, so files cannot be sent to it. No change to the call can fix this in this Turn.",
          );
        }
        return;
      }
      await uploadFilesToThread(app, {
        channelId,
        files: files.map((file) => ({
          data: file.data,
          filename: file.filename,
        })),
        ...(threadTs ? { threadTs } : undefined),
      });
    },
  };
}
