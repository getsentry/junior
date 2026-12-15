import type { TurnStart } from "@/threads/turn-lifecycle";
import type { ThreadMessageProvenance } from "@/threads/provenance";
import type { PiMessage } from "@/core/model/pi-messages";

export function isTurnMessage(
  start: TurnStart,
  seq: number,
  message: PiMessage,
): boolean {
  return seq > start.seq && message.role !== "system";
}

export function savedTurnMessages(
  record: {
    piMessageProvenance: ThreadMessageProvenance[];
    piMessageSeqs: number[];
    piMessages: PiMessage[];
  },
  start: TurnStart | undefined,
): Array<{ message: PiMessage; provenance: ThreadMessageProvenance }> {
  if (!start) {
    return [];
  }
  return record.piMessages.flatMap((message, index) => {
    const seq = record.piMessageSeqs[index];
    return seq !== undefined && isTurnMessage(start, seq, message)
      ? [
          {
            message,
            provenance: record.piMessageProvenance[index] ?? {
              authority: "context",
            },
          },
        ]
      : [];
  });
}
