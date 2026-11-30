// The model request form of a history that holds system messages.
import {
  getCurrentSystemMessage,
  getSystemMessageText,
  type Message,
} from "@earendil-works/pi-ai";

/**
 * Return the system prompt and messages to send for this history.
 * Anthropic wants instructions that apply from the start in the top-level
 * system prompt, but pi-ai sends a later system message only before the next
 * assistant message. So the system messages before the first assistant
 * message fold into the system prompt. They do not change after that Turn,
 * so the cached prefix stays the same. A request that must share the agent
 * call's cached prefix, such as a context summary, builds its context here.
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
