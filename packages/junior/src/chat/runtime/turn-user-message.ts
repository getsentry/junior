import { buildDeterministicTurnId } from "@/chat/runtime/turn";
import type { ThreadMessage, ThreadState } from "@/chat/state/thread";
import {
  parseSlackMessageTs,
  type SlackMessageTs,
} from "@/chat/slack/timestamp";

export function getTurnUserMessage(
  thread: ThreadState,
  sessionId: string,
): ThreadMessage | undefined {
  for (let index = thread.messages.length - 1; index >= 0; index -= 1) {
    const message = thread.messages[index];
    if (message?.role !== "user") {
      continue;
    }
    if (buildDeterministicTurnId(message.id) === sessionId) {
      return message;
    }
  }

  return undefined;
}

export function getTurnUserMessageId(
  thread: ThreadState,
  sessionId: string,
): string | undefined {
  return getTurnUserMessage(thread, sessionId)?.id;
}

export function getTurnUserSlackMessageTs(
  message: ThreadMessage | undefined,
): SlackMessageTs | undefined {
  return parseSlackMessageTs(message?.meta?.slackTs);
}

export function getTurnUserReplyAttachmentContext(
  message: ThreadMessage | undefined,
): {
  inboundAttachmentCount?: number;
  omittedImageAttachmentCount?: number;
} {
  const inboundAttachmentCount = message?.meta?.attachmentCount ?? 0;
  const imageAttachmentCount = message?.meta?.imageAttachmentCount ?? 0;
  const imagesHydrated = message?.meta?.imagesHydrated === true;

  return {
    ...(inboundAttachmentCount > 0 ? { inboundAttachmentCount } : undefined),
    ...(!imagesHydrated && imageAttachmentCount > 0
      ? { omittedImageAttachmentCount: imageAttachmentCount }
      : undefined),
  };
}
