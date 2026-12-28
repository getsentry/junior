import type { ReadAttachmentSource } from "@/chat/attachments/source";
import type { Attachment } from "chat";
import type { AttachmentFile } from "@/chat/attachments/store";
import type { AttachmentStorage } from "@/chat/attachments/storage";

type SlackFile = Pick<
  Attachment,
  | "fetchMetadata"
  | "height"
  | "mimeType"
  | "name"
  | "size"
  | "type"
  | "url"
  | "width"
>;

export interface SlackFileSource {
  open: (
    url: string,
  ) => ReturnType<
    NonNullable<Extract<AttachmentFile, { open: unknown }>["open"]>
  >;
  restore(file: SlackFile): Attachment;
}

export interface AttachmentsContext {
  attachmentSource(tenant: {
    provider: string;
    providerTenantId: string;
  }): ReadAttachmentSource | undefined;
  attachmentStorage: AttachmentStorage;
  slackFileSource: SlackFileSource;
}
