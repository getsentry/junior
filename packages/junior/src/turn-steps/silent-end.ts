// Main's continuations after a run that ends with nothing anyone sees, as
// core's `onSilentEnd`. Each wraps main's own rule: one more try after an
// action review asked to confirm (chat/agent/index.ts:1647), and after empty
// output in a compacted history (index.ts:1676). Main allows each once per
// run with a flag (index.ts:1586-1590). Core allows one per key per Turn.
import { actionConfirmationRetryMessages } from "@/chat/agent/action-confirmation-retry";
import { getToolActionRejectionMarker } from "@/chat/guardian/history";
import type { PiMessage } from "@/core/model/pi-messages";
import { isToolResultMessage } from "@/chat/pi/transcript";
import { hasCompactedConversationContext } from "@/chat/services/context-compaction-marker";
import { nextEmptyOutputContinuation } from "@/chat/services/empty-output-continuation";
import type { SilentEndContinuation } from "@/core/tool";

/**
 * The `onSilentEnd` of a step, in main's order. A continuation after an ask
 * answers that ask's tool call, so an empty reply and a no-reply batch after
 * the same ask share one. One after empty output in a compacted history
 * answers the summary, and still runs after the ask's continuation.
 */
export async function silentEndContinuation(
  messages: PiMessage[],
): Promise<SilentEndContinuation[]> {
  const ask = actionConfirmationRetryMessages(messages) && askKey(messages);
  const last = messages.at(-1);
  if (last?.role !== "assistant") {
    return ask ? [{ reason: "silent_end", answers: ask }] : [];
  }
  const compacted =
    nextEmptyOutputContinuation({ attempt: 0, lastAssistant: last, messages })
      .kind === "retry";
  return [
    ...(ask ? [{ reason: "empty_output", answers: ask }] : []),
    ...(compacted
      ? [{ reason: "compaction_empty", answers: summaryKey(messages) }]
      : []),
  ];
}

// The tool call of the last ask, which action review rejected.
function askKey(messages: readonly PiMessage[]): string | undefined {
  const ask = messages
    .filter(isToolResultMessage)
    .filter((message) => getToolActionRejectionMarker(message) !== undefined)
    .at(-1);
  return ask && `ask:${ask.toolCallId}`;
}

// The position of the last compaction summary, which a History replacement
// writes once.
function summaryKey(messages: PiMessage[]): string {
  const index = messages
    .map((message, at) =>
      hasCompactedConversationContext([message]) ? at : -1,
    )
    .reduce((last, at) => Math.max(last, at), -1);
  return `summary:${index}`;
}
