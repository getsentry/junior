import type { ThreadEvent } from "./history";

export function isTurnReplyMessage(
  event: ThreadEvent,
  turnId: string,
): boolean {
  return (
    event.data.type === "message" &&
    event.data.role === "assistant" &&
    (event.turnId === undefined
      ? legacyIsTurnReplyMessageId(event.data.messageId, turnId)
      : event.turnId === turnId)
  );
}

function legacyIsTurnReplyMessageId(
  messageId: string,
  turnId: string,
): boolean {
  return messageId.startsWith(`${turnId}:assistant:`);
}
