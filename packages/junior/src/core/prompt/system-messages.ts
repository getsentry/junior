// The model request form of a history that holds system messages.
import {
  getCurrentSystemMessage,
  getSystemMessageText,
  type Message,
} from "@earendil-works/pi-ai";

/**
 * Return the system prompt and messages to send for this history. Anthropic
 * wants instructions that apply from the start in the system prompt, so the
 * system messages before the first assistant message fold into it. They do
 * not change later, so the cached prefix stays the same.
 */
export function foldLeadingSystemMessages<M extends Pick<Message, "role">>(
  systemPrompt: string,
  history: M[],
): { systemPrompt: string; messages: M[] } {
  const firstAssistant = history.findIndex(
    (message) => message.role === "assistant",
  );
  const end = firstAssistant === -1 ? history.length : firstAssistant;
  const leading = getCurrentSystemMessage(history.slice(0, end));
  return {
    systemPrompt: leading
      ? [systemPrompt, getSystemMessageText(leading)]
          .filter((text) => text.length > 0)
          .join("\n\n")
      : systemPrompt,
    messages: history.filter(
      (message, index) => index >= end || message.role !== "system",
    ),
  };
}
