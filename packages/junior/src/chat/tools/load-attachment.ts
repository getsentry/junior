import path from "node:path";
import * as z from "zod";
import type { JuniorSqlDatabase } from "@/db/db";
import { MAX_ATTACHMENT_BYTES } from "@/chat/attachments/input";
import {
  ATTACHMENT_TOO_LARGE_MESSAGE,
  AttachmentDownloadError,
  readAttachmentContent,
  storeAttachmentOnFirstUse,
} from "@/chat/attachments/download";
import type { ReadAttachmentSource } from "@/chat/attachments/source";
import { readAccessibleAttachment } from "@/chat/attachments/access";
import { attachmentIdParam } from "@/chat/attachments/tool-params";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { ATTACHMENT_DIR } from "@/chat/sandbox/paths";
import type { SandboxWorkspace } from "@/chat/sandbox/workspace";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";
import { zodTool } from "@/chat/tool-support/zod-tool";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

/** Turn a read failure that the model can relay into a tool error. */
function toolError(error: unknown): unknown {
  return error instanceof AttachmentDownloadError
    ? new ToolInputError(error.message, { cause: error })
    : error;
}

/**
 * Create a tool that restores one attachment to the sandbox: one of this
 * Conversation's, or one of a Conversation that it can read.
 *
 * The first load of a large Slack file streams it from Slack into storage
 * through the host. The sandbox never gets a Slack URL or token.
 *
 * @runBuilt loadAttachment
 */
export function createLoadAttachmentTool(args: {
  conversationId: string;
  db: JuniorSqlDatabase;
  /** Downloads a file that Junior recorded without storing it yet. */
  readAttachmentSource?: ReadAttachmentSource;
  storage: AttachmentStorage;
  workspace: SandboxWorkspace;
}) {
  return zodTool({
    description: "Load a stored attachment into the sandbox.",
    annotations: {
      destructiveHint: false,
      idempotentHint: true,
      // A large Slack file downloads from Slack on its first load.
      openWorldHint: true,
      readOnlyHint: false,
    },
    inputSchema: z.object({
      attachment_id: attachmentIdParam,
    }),
    outputSchema: juniorToolOutputSchema,
    execute: async ({ attachment_id }) => {
      const attachment = await readAccessibleAttachment({
        attachmentId: attachment_id,
        conversationId: args.conversationId,
        db: args.db,
      });
      if (!attachment || attachment.storageProvider !== args.storage.provider) {
        throw new ToolInputError(
          "Attachment not found. Use an attachment_id from the attachment context, a Slack read result, or a Conversation that this one can read.",
        );
      }
      if (attachment.bytes > MAX_ATTACHMENT_BYTES) {
        throw new ToolInputError(
          `${ATTACHMENT_TOO_LARGE_MESSAGE} No change to the call can fix this.`,
        );
      }
      let content;
      try {
        content = await readAttachmentContent({
          attachment: await storeAttachmentOnFirstUse({
            attachment,
            db: args.db,
            readAttachmentSource: args.readAttachmentSource,
            storage: args.storage,
          }),
          storage: args.storage,
        });
      } catch (error) {
        throw toolError(error);
      }
      const sandboxPath = path.posix.join(
        ATTACHMENT_DIR,
        attachment.id,
        path.posix.basename(attachment.filename),
      );
      try {
        await args.workspace.writeFileStream({
          bytes: content.bytes,
          content: await content.open(),
          path: sandboxPath,
        });
      } catch (error) {
        throw toolError(error);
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
