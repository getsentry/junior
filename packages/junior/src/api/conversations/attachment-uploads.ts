import type { User } from "@sentry/junior-plugin-api";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  AttachmentUploadError,
  createAttachmentUpload,
  writeAttachmentUpload,
} from "@/chat/attachments/uploads";
import type { AppContext } from "@/app/context-types";
import { throwApiError } from "../http";
import type {
  AttachmentUpload,
  CreateAttachmentUploadBody,
} from "../schema/conversation-attachment-upload";
import { requireWebMessageConversation } from "./create";

/** API path that takes upload bytes when storage cannot sign browser writes. */
function apiUploadPath(uploadId: string): string {
  return `/api/conversations/attachment-uploads/${encodeURIComponent(uploadId)}`;
}

/**
 * Reserve one upload for a viewer's next web Message.
 *
 * The upload is bound to the viewer, the target Conversation, and the Message
 * idempotency key. The send checks all three.
 */
export async function createAttachmentUploadForViewer(
  app: Pick<AppContext, "sql" | "stores">,
  viewer: User,
  body: CreateAttachmentUploadBody,
  storage: AttachmentStorage,
): Promise<AttachmentUpload> {
  const conversationId = await requireWebMessageConversation(
    app,
    viewer,
    body.conversationId,
    body.idempotencyKey,
  );
  const upload = await createAttachmentUpload({
    db: app.sql,
    file: {
      bytes: body.bytes,
      contentType: body.contentType,
      filename: body.filename,
    },
    scope: {
      conversationId,
      idempotencyKey: body.idempotencyKey,
      userId: viewer.id,
    },
    storage,
  });
  return {
    uploadId: upload.id,
    target: upload.target ?? {
      headers: { "content-type": body.contentType },
      method: "PUT",
      url: apiUploadPath(upload.id),
    },
  };
}

/** Take upload bytes for storage that cannot sign browser writes. */
export async function writeAttachmentUploadForViewer(
  app: Pick<AppContext, "sql">,
  args: {
    readBody: () => Promise<ArrayBuffer>;
    storage: AttachmentStorage;
    uploadId: string;
    viewer: User;
  },
): Promise<void> {
  if (args.storage.createUploadTarget) {
    // The browser writes to storage directly. Refuse before the body is
    // read, so this route never buffers bytes that it does not keep.
    throwApiError(404, "Upload not found.");
  }
  const body = Buffer.from(await args.readBody());
  try {
    await writeAttachmentUpload({
      body,
      db: app.sql,
      storage: args.storage,
      uploadId: args.uploadId,
      userId: args.viewer.id,
    });
  } catch (error) {
    if (error instanceof AttachmentUploadError) {
      throwApiError(400, error.message);
    }
    throw error;
  }
}
