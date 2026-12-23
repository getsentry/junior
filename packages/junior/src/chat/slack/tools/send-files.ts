import type { AppContext } from "@/app/context-types";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type { JuniorSqlDatabase } from "@/db/db";
import { slackFileDelivery } from "@/chat/slack/tool-support/file-delivery";
import type { SlackPostTarget } from "@/chat/slack/tool-support/context";
import {
  sendFiles,
  sendFilesInputSchema,
  sendFilesResultSchema,
  type MaterializeFile,
} from "@/chat/tool-runtime/send-files";
import type { ToolState } from "@/chat/tool-runtime/types";
import { zodTool } from "@/chat/tool-support/zod-tool";

/** @runBuilt sendFiles */
export function createSlackSendFilesTool(
  app: Pick<AppContext, "config" | "sql" | "stores">,
  context: SlackPostTarget,
  state: ToolState,
  materializeFile: MaterializeFile,
  threadId: string,
  attachments?: {
    db: JuniorSqlDatabase;
    storage: AttachmentStorage;
  },
) {
  const delivery = slackFileDelivery(
    app,
    context,
    threadId,
    Boolean(attachments),
  );
  return zodTool({
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Send one or more sandbox files into the active Slack conversation.",
    executionMode: "sequential",
    inputSchema: sendFilesInputSchema,
    outputSchema: sendFilesResultSchema,
    execute: (input, options) =>
      sendFiles(app, input, options, state, materializeFile, {
        ...(attachments
          ? { attachments: { ...attachments, threadId } }
          : undefined),
        delivery,
      }),
  });
}
