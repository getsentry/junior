import path from "node:path";
import * as z from "zod";
import { MAX_ATTACHMENT_BYTES } from "@/chat/attachments/input";
import {
  ATTACHMENT_TOO_LARGE_MESSAGE,
  readAttachmentContent,
} from "@/chat/attachments/download";
import { attachmentIdParam } from "@/chat/attachments/tool-params";
import { ATTACHMENT_DIR } from "@/chat/sandbox/paths";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import {
  attachmentToolError,
  findToolAttachment,
  storeToolAttachment,
  type ToolAttachments,
} from "@/chat/tool-support/attachments";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

/** @runBuilt loadAttachment */
export function createLoadAttachmentTool(
  args: ToolAttachments & { workspace: SandboxWorkspace },
) {
  return zodTool({
    description: "Load a stored attachment into the sandbox.",
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      openWorldHint: true,
      readOnlyHint: false,
    },
    inputSchema: z.object({
      attachment_id: attachmentIdParam,
    }),
    outputSchema: juniorToolOutputSchema,
    execute: async ({ attachment_id }) => {
      const attachment = await findToolAttachment(args, attachment_id);
      if (attachment.bytes > MAX_ATTACHMENT_BYTES) {
        throw new ToolInputError(
          `${ATTACHMENT_TOO_LARGE_MESSAGE} No change to the call can fix this.`,
        );
      }
      const content = await readAttachmentContent({
        attachment: await storeToolAttachment(args, attachment),
        storage: args.storage,
      });
      const sandboxPath = path.posix.join(
        ATTACHMENT_DIR,
        attachment.id,
        path.posix.basename(attachment.filename),
      );
      try {
        await args.workspace.writeFileStream({
          bytes: content.bytes,
          open: content.open,
          path: sandboxPath,
        });
      } catch (error) {
        throw attachmentToolError(error);
      }
      return {
        path: sandboxPath,
        filename: attachment.filename,
        mime_type: attachment.contentType,
        bytes: content.bytes,
      };
    },
  });
}
