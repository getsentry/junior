import { readMessageAttachments } from "@/chat/attachments/input";
import { normalizeThreadText } from "@/chat/services/thread-memory";
import type { ThreadMessage } from "@/chat/state/thread";
import type { ThreadAuthor } from "@/threads/message-meta";
import type { MailboxTurnInput } from "@/turn-steps/mailbox-turn";
import type { InboundMessage } from "@/turn-steps/inbound-message";

export function webThreadMessage(
  message: InboundMessage,
  author: ThreadAuthor,
): ThreadMessage {
  const attachments = readMessageAttachments(message.input.attachments);
  const { artifactComments, reviewItemChange } = message.input;
  return {
    id: message.inboundMessageId,
    role: "user",
    text: normalizeThreadText(message.input.text),
    createdAtMs: message.createdAtMs,
    author,
    ...(message.input.authorIdentityId
      ? { authorIdentityId: message.input.authorIdentityId }
      : undefined),
    meta: {
      ...(artifactComments ? { artifactComments } : undefined),
      ...(attachments.length ? { attachments } : undefined),
      explicitMention: true,
      ...(reviewItemChange
        ? { reviewItemChanges: [reviewItemChange] }
        : undefined),
      source: "web",
      trustedAuthor: true,
    },
  };
}

export function webTurnInputMessages(
  batch: readonly Pick<MailboxTurnInput, "author" | "message">[],
): ThreadMessage[] {
  return batch.map((entry, index) => {
    const message = webThreadMessage(entry.message, entry.author);
    return index === 0
      ? { ...message, meta: { ...message.meta, replied: false } }
      : message;
  });
}
