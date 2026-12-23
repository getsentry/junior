import type { ThreadsContext } from "@/threads/context";
import type { ToolState } from "@/chat/tool-runtime/types";
import {
  sendFiles,
  sendFilesInputSchema,
  sendFilesResultSchema,
  type FileAttachments,
  type MaterializeFile,
} from "@/chat/tool-runtime/send-files";
import { zodTool } from "@/chat/tool-support/zod-tool";

/** @runBuilt sendFiles */
export function createSendFilesTool(
  app: Pick<ThreadsContext, "stores">,
  state: ToolState,
  materializeFile: MaterializeFile,
  attachments: FileAttachments,
) {
  return zodTool({
    annotations: {
      destructiveHint: false,
      idempotentHint: false,
      openWorldHint: true,
      readOnlyHint: false,
    },
    description:
      "Attach one or more sandbox files to the active conversation. Files use the conversation's access rules; this does not publish public URLs.",
    executionMode: "sequential",
    inputSchema: sendFilesInputSchema,
    outputSchema: sendFilesResultSchema,
    execute: (input, options) =>
      sendFiles(app, input, options, state, materializeFile, { attachments }),
  });
}
