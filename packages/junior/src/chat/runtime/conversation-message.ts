import { getMessageInboxItemChange } from "@/inbox/message-change";
import { getSlackFileId } from "@/chat/slack/attachments";
import type { Message } from "chat";
import { getMessageTimestamp } from "@/chat/slack/message/identity";
import type {
  ConversationMessage,
  ThreadConversationState,
} from "@/chat/state/conversation";
import {
  normalizeConversationText,
  upsertConversationMessage,
} from "@/chat/services/conversation-memory";
import {
  getMessageActorIdentity,
  getMessageAuthorIdentityId,
  isMessageAuthorTrusted,
} from "@/chat/services/message-actor-identity";
import {
  countPotentialImageAttachments,
  hasPotentialImageAttachment,
} from "@/chat/slack/vision-context";

/** The text of a saved Slack message that has none, such as a bare mention. */
export const NON_TEXT_MESSAGE_TEXT = "[non-text message]";

interface ConversationMessageInput {
  entry: Message;
  explicitMention?: boolean;
  text: string;
}

function resolveMessageText(args: ConversationMessageInput): string {
  const text = normalizeConversationText(args.text);
  return text || NON_TEXT_MESSAGE_TEXT;
}

/** Preserve an SDK message and its Slack metadata in durable conversation memory. */
export function toConversationMessage(
  args: ConversationMessageInput,
): ConversationMessage {
  const actor = getMessageActorIdentity(args.entry);
  const slackTs = getMessageTimestamp(args.entry);
  const messageHasPotentialImageAttachment = hasPotentialImageAttachment(
    args.entry.attachments,
  );
  const imageAttachmentCount = messageHasPotentialImageAttachment
    ? countPotentialImageAttachments(args.entry.attachments)
    : 0;
  // A bot's message waits for its own bot Identity (getsentry/junior#2439).
  // Until then it names no author, because Guardian and activity reads count
  // a message with one as a person's.
  const authorIdentityId =
    args.entry.author.isMe || args.entry.author.isBot === true
      ? undefined
      : getMessageAuthorIdentityId(args.entry);
  const reviewItemChange = getMessageInboxItemChange(args.entry);

  return {
    id: args.entry.id,
    role: args.entry.author.isMe ? "assistant" : "user",
    ...(authorIdentityId ? { authorIdentityId } : undefined),
    text: resolveMessageText(args),
    createdAtMs: args.entry.metadata.dateSent.getTime(),
    author: {
      ...(actor?.userId ? { userId: actor.userId } : undefined),
      ...(actor?.userName ? { userName: actor.userName } : undefined),
      ...(actor?.fullName ? { fullName: actor.fullName } : undefined),
      isBot:
        typeof args.entry.author.isBot === "boolean"
          ? args.entry.author.isBot
          : undefined,
    },
    meta: {
      attachmentCount: args.entry.attachments.length,
      slackFileIds: args.entry.attachments.flatMap((attachment) => {
        const id = getSlackFileId(attachment);
        return id ? [id] : [];
      }),
      explicitMention: args.explicitMention,
      imageAttachmentCount:
        imageAttachmentCount > 0 ? imageAttachmentCount : undefined,
      imagesHydrated: !messageHasPotentialImageAttachment,
      ...(reviewItemChange
        ? { reviewItemChanges: [reviewItemChange] }
        : undefined),
      source: "slack",
      ...(slackTs ? { slackTs } : undefined),
      ...(isMessageAuthorTrusted(args.entry)
        ? { trustedAuthor: true as const }
        : undefined),
    },
  };
}

/** Store a Slack message that Junior did not answer, for later turns. */
export function recordSkippedConversationMessage(args: {
  conversation: ThreadConversationState;
  message: Message;
  skippedReason: string;
  text: string;
}): void {
  const conversationMessage = toConversationMessage({
    entry: args.message,
    explicitMention: Boolean(args.message.isMention),
    text: args.text,
  });
  upsertConversationMessage(args.conversation, {
    ...conversationMessage,
    meta: {
      ...conversationMessage.meta,
      replied: false,
      skippedReason: args.skippedReason,
    },
  });
}
