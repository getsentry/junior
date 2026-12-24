import type { Message } from "chat";
import type { InboxItemChangeRecord } from "@/threads/inbox-item-change";

const messageChangeRecords = new WeakMap<Message, InboxItemChangeRecord>();

export function bindMessageInboxItemChange(
  message: Message,
  record: InboxItemChangeRecord | undefined,
): void {
  if (record) messageChangeRecords.set(message, record);
}

export function getMessageInboxItemChange(
  message: Message,
): InboxItemChangeRecord | undefined {
  return messageChangeRecords.get(message);
}
