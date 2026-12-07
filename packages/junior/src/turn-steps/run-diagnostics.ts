import type { AssistantMessage } from "@earendil-works/pi-ai";
import type { LogAttributes } from "@/chat/log-context";
import type { PiMessage } from "@/core/model/pi-messages";
import {
  extractAssistantText,
  getTerminalAssistantMessages,
} from "@/chat/pi/transcript";
import { sanitizeAssistantText } from "@/chat/services/assistant-reply";

/**
 * Gives main's diagnostics of a Turn's messages
 * (chat/services/turn-result.ts buildTurnResult): its message counts,
 * whether its final text has words, and its last stop reason.
 */
export function runMessageAttributes(
  messages: readonly PiMessage[],
): LogAttributes {
  const assistant = messages.filter(
    (message): message is AssistantMessage => message.role === "assistant",
  );
  const toolResults = messages.filter(
    (message) => message.role === "toolResult",
  );
  const terminal = getTerminalAssistantMessages(messages);
  const primaryText = sanitizeAssistantText(
    terminal.map((message) => extractAssistantText(message)).join("\n\n"),
  ).trim();
  const stopReason = terminal.at(-1)?.stopReason;
  return {
    "app.ai.assistant_messages": assistant.length,
    "app.ai.tool_call_count": assistant.flatMap((message) =>
      message.content.filter((part) => part.type === "toolCall"),
    ).length,
    "app.ai.tool_results": toolResults.length,
    "app.ai.tool_error_results": toolResults.filter(
      (message) => message.role === "toolResult" && message.isError,
    ).length,
    "app.ai.used_primary_text": Boolean(primaryText),
    ...(stopReason
      ? { "gen_ai.response.finish_reasons": [stopReason] }
      : undefined),
  };
}
