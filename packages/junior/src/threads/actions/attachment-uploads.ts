import type { User } from "@sentry/junior-plugin-api";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import {
  AttachmentUploadError,
  createAttachmentUpload,
  writeAttachmentUpload,
} from "@/chat/attachments/uploads";
import type { ThreadsContext } from "@/threads/context";
import type { BaseContext } from "@/base-context";
import { throwApiError } from "@/operations/http";
import type {
  AttachmentUpload,
  CreateAttachmentUploadBody,
} from "@/threads/schema/attachment-upload";
import { requireWebMessageThread } from "@/threads/actions/create";

function apiUploadPath(uploadId: string): string {
  return `/api/attachment-uploads/${encodeURIComponent(uploadId)}`;
}

export async function createAttachmentUploadForViewer(
  app: Pick<BaseContext, "sql"> & Pick<ThreadsContext, "stores">,
  viewer: User,
  body: CreateAttachmentUploadBody,
  storage: AttachmentStorage,
): Promise<AttachmentUpload> {
  const threadId = await requireWebMessageThread(
    app,
    viewer,
    body.threadId,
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
      threadId,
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

export async function writeAttachmentUploadForViewer(
  app: Pick<BaseContext, "sql">,
  args: {
    readBody: () => Promise<ArrayBuffer>;
    storage: AttachmentStorage;
    uploadId: string;
    viewer: User;
  },
): Promise<void> {
  if (args.storage.createUploadTarget) {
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
