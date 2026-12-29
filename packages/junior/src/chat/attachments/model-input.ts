import type { BaseContext } from "@/base-context";
import { escapeTagText, renderTag } from "@sentry/junior-plugin-api";
import type { AgentAttachment } from "@/chat/attachments/agent-attachment";
import { AttachmentDownloadError } from "./download";
import type { MessageAttachment } from "./input";
import { detectImageMediaType, isVisionImageMediaType } from "./media";
import { readLiveAttachment } from "./store";
import type { AttachmentStorage } from "./storage";

export const MAX_MODEL_ATTACHMENTS = 3;

export type ModelImageCount = { used: number };
export const MAX_MODEL_ATTACHMENT_BYTES = 5 * 1024 * 1024;

export function attachmentFactLines(args: {
  filename?: string | undefined;
  mediaType: string;
}): string[] {
  return [
    `filename: ${escapeTagText(args.filename ?? "unnamed")}`,
    `media_type: ${escapeTagText(args.mediaType)}`,
  ];
}

export function buildStoredAttachmentPromptText(args: {
  attachmentId: string;
  filename?: string | undefined;
  mediaType: string;
}): string {
  return renderTag("attachment", {}, [
    ...attachmentFactLines(args),
    `attachment_id: ${args.attachmentId}`,
    "Use loadAttachment with this id to access the original file.",
  ]);
}

export async function readStoredBytes(
  app: Pick<BaseContext, "sql">,
  args: {
    attachment: MessageAttachment;
    threadId: string;
    storage: AttachmentStorage;
  },
): Promise<Buffer> {
  const record = await readLiveAttachment({
    attachmentId: args.attachment.id,
    threadId: args.threadId,
    db: app.sql,
  });
  if (
    !record ||
    record.storageProvider !== args.storage.provider ||
    record.storageKey === null
  ) {
    throw new AttachmentDownloadError(
      "Input attachment is no longer available.",
    );
  }
  const body = await args.storage.get(record.storageKey);
  if (!body) {
    throw new AttachmentDownloadError(
      "Input attachment contents are unavailable.",
    );
  }
  const data = Buffer.from(await new Response(body).arrayBuffer());
  if (data.byteLength !== record.bytes) {
    throw new Error("Input attachment size does not match stored metadata.");
  }
  return data;
}

export async function loadInputAttachments(
  app: Pick<BaseContext, "sql">,
  args: {
    attachments: readonly MessageAttachment[];
    threadId: string;
    modelImages?: ModelImageCount | undefined;
    storage: AttachmentStorage;
  },
): Promise<AgentAttachment[]> {
  const images = args.modelImages ?? { used: 0 };
  return await Promise.all(
    // oxlint-disable-next-line junior/bounded-fan-out -- A Message has at most MAX_INPUT_ATTACHMENTS files.
    args.attachments.map(async (attachment): Promise<AgentAttachment> => {
      const base = {
        attachmentId: attachment.id,
        filename: attachment.filename,
        mediaType: attachment.contentType,
      };
      const native =
        isVisionImageMediaType(attachment.contentType) &&
        attachment.bytes <= MAX_MODEL_ATTACHMENT_BYTES &&
        images.used < MAX_MODEL_ATTACHMENTS;
      if (!native) {
        return {
          ...base,
          promptText: buildStoredAttachmentPromptText({
            attachmentId: attachment.id,
            filename: attachment.filename,
            mediaType: attachment.contentType,
          }),
        };
      }
      images.used += 1;
      const data = await readStoredBytes(app, {
        attachment,
        threadId: args.threadId,
        storage: args.storage,
      });
      const mediaType = detectImageMediaType(data);
      if (!mediaType) {
        return {
          ...base,
          promptText: buildStoredAttachmentPromptText({
            attachmentId: attachment.id,
            filename: attachment.filename,
            mediaType: attachment.contentType,
          }),
        };
      }
      return { ...base, data, mediaType };
    }),
  );
}
