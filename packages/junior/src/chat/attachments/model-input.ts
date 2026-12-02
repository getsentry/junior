import type { AppContext } from "@/app/context-types";
import { escapeTagText, renderTag } from "@sentry/junior-plugin-api";
import type { AgentAttachment } from "@/chat/agent/types";
import type { MessageAttachment } from "./input";
import { detectImageMediaType, isVisionImageMediaType } from "./media";
import { readLiveAttachment } from "./store";
import type { AttachmentStorage } from "./storage";

/**
 * Most current-message images that Slack and web send to the model in the
 * prompt. Other files, and images past the cap, get a `loadAttachment` note.
 */
export const MAX_MODEL_ATTACHMENTS = 3;

/**
 * The images that a Turn has sent the model inline, so a Turn that resolves
 * its inputs' files in several calls keeps one MAX_MODEL_ATTACHMENTS cap.
 */
export type ModelImageCount = { used: number };
/** Largest file that Slack and web send to the model in the prompt. */
export const MAX_MODEL_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/**
 * Render the name and type lines of an attachment tag. The person who
 * attached the file chose its name, so both are escaped.
 */
export function attachmentFactLines(args: {
  filename?: string | undefined;
  mediaType: string;
}): string[] {
  return [
    `filename: ${escapeTagText(args.filename ?? "unnamed")}`,
    `media_type: ${escapeTagText(args.mediaType)}`,
  ];
}

/** Tell the model how to read a stored file that the prompt does not carry. */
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

async function readStoredBytes(
  app: Pick<AppContext, "sql">,
  args: {
    attachment: MessageAttachment;
    conversationId: string;
    storage: AttachmentStorage;
  },
): Promise<Buffer> {
  const record = await readLiveAttachment({
    attachmentId: args.attachment.id,
    conversationId: args.conversationId,
    db: app.sql,
  });
  // Only web uploads reach here, and a web upload is always stored.
  if (
    !record ||
    record.storageProvider !== args.storage.provider ||
    record.storageKey === null
  ) {
    throw new Error("Input attachment is no longer available.");
  }
  const body = await args.storage.get(record.storageKey);
  if (!body) throw new Error("Input attachment contents are unavailable.");
  const data = Buffer.from(await new Response(body).arrayBuffer());
  if (data.byteLength !== record.bytes) {
    throw new Error("Input attachment size does not match stored metadata.");
  }
  return data;
}

/**
 * Build model input for the stored files of one web Message.
 *
 * Like Slack, the first images within the size limit go to the model as
 * images. Every other file gets a note that points to `loadAttachment`.
 */
export async function loadInputAttachments(
  app: Pick<AppContext, "sql">,
  args: {
    attachments: readonly MessageAttachment[];
    conversationId: string;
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
        conversationId: args.conversationId,
        storage: args.storage,
      });
      // The bytes set the type, as on Slack. Bytes that are not an image
      // stay a stored file.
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
