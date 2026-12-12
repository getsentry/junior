import { defineOperation, writeAnnotations } from "@/api/operation";
import {
  attachmentUploadSchema,
  createAttachmentUploadBodySchema,
} from "../schema/attachment-upload";
import { createAttachmentUploadForViewer } from "../attachment-uploads";

/** Reserve an upload for one file that a later Message attaches. */
export const createAttachmentUploadOperation = defineOperation({
  name: "createAttachmentUpload",
  description:
    "Reserve an upload for one file. Send the file bytes with the request in `target`, then pass `uploadId` in `uploadIds` of the message that attaches it.",
  input: createAttachmentUploadBodySchema,
  output: attachmentUploadSchema,
  annotations: { ...writeAnnotations, idempotentHint: false },
  run: (viewer, body, services) =>
    createAttachmentUploadForViewer(
      services.app,
      viewer,
      body,
      services.attachmentStorage,
    ),
  api: {
    method: "POST",
    path: "/api/attachment-uploads",
    bodyLimit: 8_192,
  },
});
