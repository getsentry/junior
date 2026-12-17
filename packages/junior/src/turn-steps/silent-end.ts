import { actionConfirmationRetryMessages } from "@/chat/agent/action-confirmation-retry";
import { getToolActionRejectionMarker } from "@/chat/guardian/history";
import type { PiMessage } from "@/core/model/pi-messages";
import { isToolResultMessage } from "@/chat/pi/transcript";
import { hasCompactedThreadContext } from "@/chat/services/context-compaction-marker";
import { nextEmptyOutputContinuation } from "@/chat/services/empty-output-continuation";
import type { SilentEndContinuation } from "@/core/tool";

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

function askKey(messages: readonly PiMessage[]): string | undefined {
  const ask = messages
    .filter(isToolResultMessage)
    .filter((message) => getToolActionRejectionMarker(message) !== undefined)
    .at(-1);
  return ask && `ask:${ask.toolCallId}`;
}

function summaryKey(messages: PiMessage[]): string {
  const index = messages
    .map((message, at) => (hasCompactedThreadContext([message]) ? at : -1))
    .reduce((last, at) => Math.max(last, at), -1);
  return `summary:${index}`;
}
