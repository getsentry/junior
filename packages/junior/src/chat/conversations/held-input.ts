import type { ConversationMessage } from "@/chat/state/conversation";

/**
 * Skip reason on the Message that saves held input: a stopped Conversation's,
 * or one's at the automated-turn limit. Stored rows keep the old name.
 */
export const STOPPED_CONVERSATION_SKIP_REASON = "stopped conversation";

/** Return whether a Message saves input that a Conversation held. */
export function isHeldInputMessage(message: ConversationMessage): boolean {
  return message.meta?.skippedReason === STOPPED_CONVERSATION_SKIP_REASON;
}
