import type { ContentBlock } from "@agentclientprotocol/sdk";
import type { AppContext } from "@/app/context-types";
import type { BaseContext } from "@/base-context";
import {
  AttachmentDownloadError,
  readAttachmentContent,
} from "@/chat/attachments/download";
import type { MessageAttachment } from "@/chat/attachments/input";
import {
  detectImageMediaType,
  isVisionImageMediaType,
} from "@/chat/attachments/media";
import { MAX_MODEL_ATTACHMENT_BYTES } from "@/chat/attachments/model-input";
import { readLiveAttachment } from "@/chat/attachments/store";
import { getThreadAttachmentLink } from "@/chat/dashboard-link";
import { mapBounded } from "@/fan-out";
import type { ThreadEvent } from "@/threads/history";
import type { TimedMessage } from "./questions";

function fileLinks(
  app: Pick<BaseContext, "config">,
  threadId: string,
  files: readonly Pick<MessageAttachment, "filename" | "id">[],
): string {
  return files
    .map(({ filename, id }) => {
      const label = filename.replace(/[[\]\\]/g, "\\$&");
      const url = getThreadAttachmentLink(app, threadId, id);
      return url ? `[${label}](${url})` : label;
    })
    .join("\n\n");
}

export function fileMessages(
  app: Pick<BaseContext, "config">,
  threadId: string,
  event: ThreadEvent,
): TimedMessage[] {
  if (event.data.type !== "attachments_delivered") return [];
  return [
    {
      createdAtMs: event.createdAtMs,
      id: `files:${event.seq}`,
      role: "assistant",
      text: fileLinks(app, threadId, event.data.attachments),
    },
  ];
}

async function readImage(
  app: Pick<AppContext, "attachmentStorage" | "sql">,
  threadId: string,
  file: MessageAttachment,
): Promise<ContentBlock | undefined> {
  if (
    !isVisionImageMediaType(file.contentType) ||
    file.bytes > MAX_MODEL_ATTACHMENT_BYTES
  ) {
    return undefined;
  }
  const attachment = await readLiveAttachment({
    attachmentId: file.id,
    threadId,
    db: app.sql,
  });
  if (!attachment) return undefined;
  try {
    const content = await readAttachmentContent({
      attachment,
      storage: app.attachmentStorage,
    });
    const data = Buffer.from(
      await new Response(await content.open()).arrayBuffer(),
    );
    const mimeType = detectImageMediaType(data);
    return mimeType
      ? { type: "image", data: data.toString("base64"), mimeType }
      : undefined;
  } catch (error) {
    if (error instanceof AttachmentDownloadError) return undefined;
    throw error;
  }
}

export async function messageContent(
  app: Pick<AppContext, "attachmentStorage" | "config" | "sql">,
  threadId: string,
  message: { files?: readonly MessageAttachment[] | undefined; text: string },
): Promise<ContentBlock[]> {
  const files = message.files ?? [];
  const images = await mapBounded(files, (file) =>
    readImage(app, threadId, file),
  );
  const links = fileLinks(
    app,
    threadId,
    files.filter((_, index) => !images[index]),
  );
  const text = [message.text, links].filter(Boolean).join("\n\n");
  return [
    ...(text ? [{ type: "text" as const, text }] : []),
    ...images.filter((image) => image !== undefined),
  ];
}
