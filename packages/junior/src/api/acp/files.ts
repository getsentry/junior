import type { ContentBlock } from "@agentclientprotocol/sdk";
import type { AppContext } from "@/app/context-types";
import type { BaseContext } from "@/base-context";
import { AttachmentDownloadError } from "@/chat/attachments/download";
import type { MessageAttachment } from "@/chat/attachments/input";
import {
  detectImageMediaType,
  isVisionImageMediaType,
} from "@/chat/attachments/media";
import {
  MAX_MODEL_ATTACHMENT_BYTES,
  readStoredBytes,
} from "@/chat/attachments/model-input";
import { getThreadAttachmentLink } from "@/chat/dashboard-link";
import { logException } from "@/chat/logging";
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
  try {
    const data = await readStoredBytes(app, {
      attachment: file,
      threadId,
      storage: app.attachmentStorage,
    });
    const mimeType = detectImageMediaType(data);
    return mimeType
      ? { type: "image", data: data.toString("base64"), mimeType }
      : undefined;
  } catch (error) {
    if (!(error instanceof AttachmentDownloadError)) {
      logException(error, "acp.image.read.failed", {
        "gen_ai.conversation.id": threadId,
      });
    }
    return undefined;
  }
}

export async function messageContent(
  app: Pick<AppContext, "attachmentStorage" | "config" | "sql">,
  threadId: string,
  message: { files?: readonly MessageAttachment[] | undefined; text: string },
): Promise<ContentBlock[]> {
  const files = await mapBounded(
    message.files ?? [],
    async (file): Promise<ContentBlock> =>
      (await readImage(app, threadId, file)) ?? {
        type: "text",
        text: `\n\n${fileLinks(app, threadId, [file])}`,
      },
  );
  return message.text
    ? [{ type: "text", text: message.text }, ...files]
    : files;
}
