// Main's continuations after a run that ends with nothing anyone sees, as
// core's `onSilentEnd`. Each wraps main's own rule: one more try after an
// action review asked to confirm (chat/agent/index.ts:1647), and after empty
// output in a compacted history (index.ts:1676). Main allows each once per
// run with a flag. Core reads it from the Turn's facts instead.
import { actionConfirmationRetryMessages } from "@/chat/agent/action-confirmation-retry";
import { getToolActionRejectionMarker } from "@/chat/guardian/history";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";
import type { PiMessage } from "@/chat/pi/messages";
import {
  isToolResultMessage,
  normalizeToolNameFromResult,
} from "@/chat/pi/transcript";
import { nextEmptyOutputContinuation } from "@/chat/services/empty-output-continuation";
import type { StepTools } from "@/core/tool";

/**
 * The `onSilentEnd` of a claimed Turn. An empty reply gets its step again
 * only on the step's first try. A batch that ended the Turn after an ask
 * gets one more step, unless a no-reply result after that ask already ran.
 */
export function silentEndContinuation(turn: {
  attempts: number;
}): NonNullable<StepTools["onSilentEnd"]> {
  return async (messages) => {
    const last = messages.at(-1);
    if (last?.role === "assistant") {
      return (
        turn.attempts === 1 &&
        (actionConfirmationRetryMessages(messages) !== undefined ||
          nextEmptyOutputContinuation({
            attempt: 0,
            lastAssistant: last,
            messages,
          }).kind === "retry")
      );
    }
    return (
      actionConfirmationRetryMessages(messages) !== undefined &&
      noRepliesSinceAsk(messages) < 2
    );
  };
}

function noRepliesSinceAsk(messages: readonly PiMessage[]): number {
  let ask = messages.length - 1;
  while (ask >= 0 && !getToolActionRejectionMarker(messages[ask])) ask -= 1;
  return messages
    .slice(ask + 1)
    .filter(
      (message) =>
        isToolResultMessage(message) &&
        normalizeToolNameFromResult(message) === NO_REPLY_TOOL_NAME,
    ).length;
}
