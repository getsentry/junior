import type { AppContext } from "@/app/context-types";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { JuniorSqlDatabase } from "@/db/db";
import { isConversationDeliveryPaused } from "@/conversations/delivery-pause";
import { uploadFilesToConversation } from "@/chat/slack/outbound";
import type { SlackPostTarget } from "@/chat/slack/tool-support/context";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  sendFiles,
  sendFilesInputSchema,
  sendFilesResultSchema,
  type FileDelivery,
  type MaterializeFile,
} from "@/chat/tool-support/send-files";
import type { ToolState } from "@/chat/tool-support/types";
import { zodTool } from "@/chat/tool-support/zod-tool";

/**
 * Deliver files to the active Slack Location and retain Conversation
 * attachments. While the Conversation is detached from Slack, or when the
 * Turn answers only in the Conversation, files are only retained.
 *
 * @runBuilt sendFiles
 */
export function createSlackSendFilesTool(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  context: SlackPostTarget,
  state: ToolState,
  materializeFile: MaterializeFile,
  conversationId: string,
  attachments?: {
    db: JuniorSqlDatabase;
    storage: AttachmentStorage;
  },
) {
  const channelId = context.locationChannelId;
  const threadTs = context.threadTs ?? context.messageTs;
  const delivery: FileDelivery = {
    key: `${channelId}:${threadTs ?? ""}`,
    async send(files) {
      if (context.answersInConversation) {
        if (!attachments) {
          throw new ToolInputError(
            "This Turn answers only in the conversation, and the conversation cannot store files. No change to the call can fix this in this Turn.",
          );
        }
        return;
      }
      // Read the pause at send time: a person can detach while this Turn
      // runs.
      if (await isConversationDeliveryPaused(app, conversationId)) {
        if (!attachments) {
          throw new ToolInputError(
            "This conversation is detached from Slack, so files cannot be sent to it. No change to the call can fix this in this Turn.",
          );
        }
        return;
      }
      await uploadFilesToConversation(app, {
        channelId,
        files: files.map((file) => ({
          data: file.data,
          filename: file.filename,
        })),
        ...(threadTs ? { threadTs } : undefined),
      });
    },
  };
  return zodTool({
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Send one or more sandbox files into the active Slack conversation.",
    inputSchema: sendFilesInputSchema,
    outputSchema: sendFilesResultSchema,
    execute: (input, options) =>
      sendFiles(app, input, options, state, materializeFile, {
        ...(attachments
          ? { attachments: { ...attachments, conversationId } }
          : undefined),
        delivery,
      }),
  });
}
