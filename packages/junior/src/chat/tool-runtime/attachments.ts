import type { BaseContext } from "@/base-context";
import type { ToolRuntimeContext } from "@/chat/tool-runtime/types";
import { readAccessibleAttachment } from "@/threads/attachment-access";
import {
  AttachmentDownloadError,
  storeAttachmentOnFirstUse,
} from "@/chat/attachments/download";
import type { ReadAttachmentSource } from "@/chat/attachments/source";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import type {
  AttachmentRecord,
  StoredAttachmentRecord,
} from "@/chat/attachments/store";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type { JuniorSqlDatabase } from "@/db/db";

export interface ToolAttachments {
  threadId: string;
  db: JuniorSqlDatabase;
  readAttachmentSource?: ReadAttachmentSource;
  storage: AttachmentStorage;
}

export function toolAttachmentStore(
  context: Pick<ToolRuntimeContext, "attachmentStorage" | "threadId"> & {
    app: Pick<BaseContext, "sql">;
  },
) {
  const storage = context.attachmentStorage;
  return storage
    ? { threadId: context.threadId, db: context.app.sql, storage }
    : undefined;
}

export function attachmentToolError(error: unknown): unknown {
  return error instanceof AttachmentDownloadError
    ? new ToolInputError(error.message, { cause: error })
    : error;
}

export async function findToolAttachment(
  { threadId, db, storage }: ToolAttachments,
  attachmentId: string,
): Promise<AttachmentRecord> {
  const attachment = await readAccessibleAttachment({
    attachmentId,
    threadId,
    db,
  });
  if (!attachment || attachment.storageProvider !== storage.provider) {
    throw new ToolInputError(
      "Attachment not found. Use an attachment_id from the attachment context, a Slack read result, or a Thread that this one can read.",
    );
  }
  return attachment;
}

export async function storeToolAttachment(
  { db, readAttachmentSource, storage }: ToolAttachments,
  attachment: AttachmentRecord,
): Promise<StoredAttachmentRecord> {
  try {
    return await storeAttachmentOnFirstUse({
      attachment,
      db,
      readAttachmentSource,
      storage,
    });
  } catch (error) {
    throw attachmentToolError(error);
  }
}
