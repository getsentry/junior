// The history entries that a step commits, keyed so a rerun of the step
// writes each one once.
import type {
  AssistantMessage,
  ToolResultMessage,
  UserMessage,
} from "@earendil-works/pi-ai";
import { contextProvenance } from "@/chat/conversations/provenance";
import { historyItemFromPiMessage } from "@/core/history/items";
import type { HostEvent } from "@/core/history/write";
import type { PromptMessage } from "@/core/prompt/assemble";
import { inputEventKey } from "@/core/turn/inbox";
import {
  afterReplyEventKey,
  promptEventKey,
  stepEventKey,
} from "@/core/turn/replies";

/**
 * The history entries of a step's prompt messages. An input's entry has the
 * input's key, so writing it marks the input read.
 */
export function promptHistoryEntries(
  turn: { turnId: string; stepSeq: number },
  prompt: PromptMessage[],
) {
  // A fragment's key counts only its own messages: a retry of the step
  // after its prompt saved leaves out the read inputs and the fragments
  // that need them, and the rest must keep their keys.
  const seen = new Map<string, number>();
  return prompt.map((entry) =>
    entry.source === "input"
      ? {
          item: historyItemFromPiMessage(entry.message, entry.provenance),
          idempotencyKey: inputEventKey(entry.inputIds[0]),
          createdAtMs: entry.message.timestamp,
        }
      : {
          item: historyItemFromPiMessage(entry.message, contextProvenance),
          idempotencyKey: promptEventKey(
            turn.turnId,
            turn.stepSeq,
            fragmentPart(seen, entry.fragment),
          ),
          createdAtMs: entry.message.timestamp,
        },
  );
}

/** The event type that marks an input read by another input's message. */
const INPUT_READ_EVENT_TYPE = "turn_input_read";

/**
 * The events that mark read the inputs that share a message with an earlier
 * input, keyed by each input, as a message keys its first input.
 */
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

/**
 * The history entries of a step's own messages, keyed so Delivery finds the
 * Turn's replies.
 */
export function stepHistoryEntries(
  turn: { turnId: string; stepSeq: number },
  messages: Array<AssistantMessage | ToolResultMessage>,
) {
  return messages.map((message, index) => ({
    item: historyItemFromPiMessage(message, contextProvenance),
    idempotencyKey: stepEventKey(turn.turnId, turn.stepSeq, index),
    createdAtMs: message.timestamp,
  }));
}

/** The history entries of the host messages after a step's messages. */
export function afterReplyHistoryEntries(
  turn: { turnId: string; stepSeq: number },
  messages: UserMessage[],
) {
  return messages.map((message, index) => ({
    item: historyItemFromPiMessage(message, contextProvenance),
    idempotencyKey: afterReplyEventKey(turn.turnId, turn.stepSeq, index),
    createdAtMs: message.timestamp,
  }));
}
