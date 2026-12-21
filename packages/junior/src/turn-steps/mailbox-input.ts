import { readMessageAttachments } from "@/chat/attachments/input";
import { normalizeThreadText } from "@/chat/services/thread-memory";
import type { ThreadMessage } from "@/chat/state/thread";
import type { ThreadAuthor } from "@/threads/message-meta";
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
