import type {
  AssistantMessage,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import {
  CONTEXT_PROVENANCE,
  historyItemFromPiMessage,
} from "@/core/history/items";
import { INPUT_READ_EVENT_TYPE } from "@/core/history/host-event-types";
import type { HostEvent } from "@/core/history/write";
import type { PromptMessage } from "@/core/prompt/assemble";
import { inputEventKey } from "@/core/turn/inbox";
import {
  afterReplyEventKey,
  promptEventKey,
  stepEventKey,
} from "@/core/turn/replies";

export function promptHistoryEntries(
  turn: { turnId: string; stepSeq: number },
  prompt: PromptMessage[],
) {
  const seen = new Map<string, number>();
  return prompt.map((entry) =>
    entry.source === "input"
      ? {
          item: historyItemFromPiMessage(entry.message, entry.provenance),
          idempotencyKey: inputEventKey(entry.inputIds[0]),
          createdAtMs: entry.message.timestamp,
        }
      : {
          item: historyItemFromPiMessage(entry.message, CONTEXT_PROVENANCE),
          idempotencyKey: promptEventKey(
            turn.turnId,
            turn.stepSeq,
            fragmentPart(seen, entry.fragment),
          ),
          createdAtMs: entry.message.timestamp,
        },
  );
}

export function promptInputReadEvents(prompt: PromptMessage[]): HostEvent[] {
  return prompt.flatMap((entry) => {
    if (entry.source !== "input") return [];
    const [first, ...rest] = entry.inputIds;
    return rest.map((inputId) => ({
      type: INPUT_READ_EVENT_TYPE,
      schemaVersion: 1,
      payload: { inputId, readWith: first },
      idempotencyKey: inputEventKey(inputId),
      createdAtMs: entry.message.timestamp,
    }));
  });
}

function fragmentPart(seen: Map<string, number>, fragment: string): string {
  const count = seen.get(fragment) ?? 0;
  seen.set(fragment, count + 1);
  return `${fragment}:${count}`;
}

export function stepHistoryEntries(
  turn: { turnId: string; stepSeq: number },
  messages: Array<AssistantMessage | ToolResultMessage>,
) {
  return messages.map((message, index) => ({
    item: historyItemFromPiMessage(message, CONTEXT_PROVENANCE),
    idempotencyKey: stepEventKey(turn.turnId, turn.stepSeq, index),
    createdAtMs: message.timestamp,
  }));
}

export function afterReplyHistoryEntries(
  turn: { turnId: string; stepSeq: number },
  messages: UserMessage[],
) {
  return messages.map((message, index) => ({
    item: historyItemFromPiMessage(message, CONTEXT_PROVENANCE),
    idempotencyKey: afterReplyEventKey(turn.turnId, turn.stepSeq, index),
    createdAtMs: message.timestamp,
  }));
}
