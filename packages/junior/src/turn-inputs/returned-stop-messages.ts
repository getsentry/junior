import type { SourcedUnreadInput } from "@/core/turn/inbox";
import { turnInputPayloadSchema } from "@/turn-records/input-payload";
import { stopShowsWaitingInput } from "@/threads/kind-behavior";
import type { StopThreadTurnResponse } from "@/threads/schema/stop";

export function returnedStopMessages(
  inputs: readonly SourcedUnreadInput[],
  userIds: readonly string[],
): StopThreadTurnResponse["stoppedMessages"] {
  return inputs.flatMap((input) => {
    if (!stopShowsWaitingInput(input.source.kind)) return [];
    const { actor, text } = turnInputPayloadSchema.parse(input.payload);
    if (actor.platform !== "web" || !userIds.includes(actor.userId)) return [];
    const returned = text.trim();
    return returned
      ? [{ inboundMessageId: input.idempotencyKey, text: returned }]
      : [];
  });
}
