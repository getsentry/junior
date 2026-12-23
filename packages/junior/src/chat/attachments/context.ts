import type { ReadAttachmentSource } from "@/chat/attachments/source";
import type { AttachmentStorage } from "@/chat/attachments/storage";

export interface AttachmentsContext {
  attachmentSource(tenant: {
    provider: string;
    providerTenantId: string;
  }): ReadAttachmentSource | undefined;
  attachmentStorage: AttachmentStorage;
}
