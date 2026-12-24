import type { ThreadsContext } from "@/threads/context";
import { mapBounded } from "@/fan-out";
import { createHash } from "node:crypto";
import { storeAttachments } from "@/chat/attachments/store";
import type { AttachmentStorage } from "@/chat/attachments/storage";
import { recordAttachmentsDelivered } from "@/threads/projection";
import type { JuniorSqlDatabase } from "@/db/db";
import * as z from "zod";
import { createOperationKey } from "@/chat/tool-support/idempotency";
import {
  sandboxFileReferenceSchema,
  type SandboxFileMaterializationInput,
  type SandboxFileReferenceInput,
} from "@/chat/sandbox/file-uploads";
import type { SandboxFileUpload } from "@/chat/attachments/sandbox-file-upload";
import type { ToolState } from "@/chat/tool-runtime/types";
import { juniorToolOutputSchema } from "@/chat/tool-support/structured-result";

export type MaterializeFile = (
  input: SandboxFileMaterializationInput,
) => Promise<SandboxFileUpload>;

export const sendFilesResultSchema = juniorToolOutputSchema.extend({
  deduplicated: z.boolean().optional(),
  attachment_refs: z.array(
    z.object({
      id: z.string().min(1),
      filename: z.string().min(1),
    }),
  ),
});

type DeliveredAttachment = {
  bytes: number;
  contentType: string;
  filename: string;
  id: string;
};

type CachedSendFiles = {
  delivered: DeliveredAttachment[];
  toolCallId?: string;
};

function normalizeFiles(
  files: SandboxFileReferenceInput[],
): SandboxFileMaterializationInput[] {
  return files.map((file) => ({
    path: file.path,
    ...(file.filename ? { filename: file.filename } : undefined),
    ...(file.mime_type ? { mime_type: file.mime_type } : undefined),
  }));
}

function fileOperationInput(files: SandboxFileUpload[]) {
  return files.map((file) => ({
    bytes: file.bytes,
    filename: file.filename,
    mimeType: file.mimeType,
    path: file.path,
    sha256: createHash("sha256").update(file.data).digest("hex"),
  }));
}

export type FileAttachments = {
  threadId: string;
  db: JuniorSqlDatabase;
  storage: AttachmentStorage;
};

export type FileDelivery = {
  key: string;
  send: (files: SandboxFileUpload[]) => Promise<void>;
};

export const sendFilesInputSchema = z.object({
  files: z
    .array(sandboxFileReferenceSchema)
    .min(1)
    .describe(
      "One or more existing sandbox files. Objects returned by imageGenerate or webFetch can be passed unchanged.",
    ),
});

export async function sendFiles(
  app: Pick<ThreadsContext, "stores">,
  { files }: z.output<typeof sendFilesInputSchema>,
  options: { toolCallId?: string | undefined },
  state: ToolState,
  materializeFile: MaterializeFile,
  output: {
    attachments?: FileAttachments | undefined;
    delivery?: FileDelivery | undefined;
  },
): Promise<z.output<typeof sendFilesResultSchema>> {
  const materializedFiles = await mapBounded(normalizeFiles(files), (file) =>
    materializeFile(file),
  );
  return deliverFiles(app, materializedFiles, options, state, output);
}

export async function deliverFiles(
  app: Pick<ThreadsContext, "stores">,
  materializedFiles: SandboxFileUpload[],
  options: { toolCallId?: string | undefined },
  state: ToolState,
  output: {
    attachments?: FileAttachments | undefined;
    delivery?: FileDelivery | undefined;
  },
): Promise<z.output<typeof sendFilesResultSchema>> {
  const { attachments, delivery } = output;
  const operationKey = createOperationKey("sendFiles", {
    conversation_id: attachments?.threadId,
    delivery: delivery?.key,
    files: fileOperationInput(materializedFiles),
  });
  let cached = state.getOperationResult<CachedSendFiles>(operationKey);
  const deduplicated = Boolean(cached);
  if (!cached) {
    const stored = attachments
      ? await storeAttachments({
          threadId: attachments.threadId,
          db: attachments.db,
          files: materializedFiles,
          storage: attachments.storage,
        })
      : [];
    await delivery?.send(materializedFiles);
    const delivered: DeliveredAttachment[] = stored.map((attachment, index) => {
      const file = materializedFiles[index]!;
      return {
        id: attachment.id,
        filename: file.filename,
        contentType: file.mimeType,
        bytes: file.bytes,
      };
    });
    cached = {
      delivered,
      ...(options.toolCallId ? { toolCallId: options.toolCallId } : undefined),
    };
    await state.setOperationResult(operationKey, cached);
  }
  if (attachments && cached.delivered.length > 0) {
    await recordAttachmentsDelivered(app, {
      attachments: cached.delivered,
      threadId: attachments.threadId,
      ...(cached.toolCallId ? { toolCallId: cached.toolCallId } : undefined),
    });
  }
  const result: z.output<typeof sendFilesResultSchema> = {
    attachment_refs: cached.delivered.map(({ id, filename }) => ({
      id,
      filename,
    })),
  };
  if (deduplicated) result.deduplicated = true;
  return result;
}
