import { REPORT_BLOCKED_TOOL_NAME } from "@/chat/child-agents/blocked-report";
import { REPLY_TOOL_NAME } from "@/chat/turn-answer";
import type { PiMessage } from "@/core/model/pi-messages";
import {
  getPiMessageRole,
  isAssistantMessage,
  isToolResultError,
  isToolResultMessage,
  normalizeToolNameFromResult,
  trimTrailingAssistantMessages,
} from "@/chat/pi/transcript";
import { getAssistantReplyText } from "@/chat/services/assistant-reply";
import { asksPerson } from "@/chat/services/turn-result";
import { getToolActionRejectionMarker } from "@/chat/guardian/history";

const RUN_ENDING_TOOL_NAMES = new Set([
  REPLY_TOOL_NAME,
  REPORT_BLOCKED_TOOL_NAME,
]);

function endsRun(message: PiMessage): boolean {
  return (
    isToolResultMessage(message) &&
    !isToolResultError(message) &&
    RUN_ENDING_TOOL_NAMES.has(normalizeToolNameFromResult(message) ?? "")
  );
}

export function actionConfirmationRetryMessages(
  messages: readonly PiMessage[],
): PiMessage[] | undefined {
  let rejectionIndex = -1;
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const candidate = getToolActionRejectionMarker(messages[index]);
    if (candidate) {
      if (candidate.decision === "deny") {
        return undefined;
      }
      rejectionIndex = index;
      break;
    }
  }
  if (rejectionIndex < 0) {
    return undefined;
  }
  if (
    messages.slice(rejectionIndex + 1).some((message) => {
      if (
        message.role === "user" ||
        endsRun(message) ||
        asksPerson([message])
      ) {
        return true;
      }
      return isAssistantMessage(message) && getAssistantReplyText(message);
    })
  ) {
    return undefined;
  }

  const retryMessages = trimTrailingAssistantMessages([...messages]);
  if (getPiMessageRole(retryMessages.at(-1)) !== "toolResult") {
    return undefined;
  }
  return retryMessages;
}
