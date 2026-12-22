import type { InboundMessage } from "@/turn-steps/inbound-message";
import { stopShowsWaitingInput } from "./kind-behavior";
import type { StopThreadTurnResponse } from "./schema/stop";
import { legacyWebMailboxMetadataSchema } from "./web-mailbox";

export function returnedStopMessages(
  messages: readonly InboundMessage[],
  userIds: readonly string[],
): StopThreadTurnResponse["stoppedMessages"] {
  return messages.flatMap((message) => {
    if (!stopShowsWaitingInput(message.source)) return [];
    const metadata = legacyWebMailboxMetadataSchema.safeParse(
      message.input.metadata,
    );
    if (!metadata.success) return [];
    if (!userIds.includes(metadata.data.authorUserId)) return [];
    const text = message.input.text.trim();
    return text ? [{ inboundMessageId: message.inboundMessageId, text }] : [];
  });
}
