// The model request form of a history that holds system messages.
import {
  getCurrentSystemMessage,
  getSystemMessageText,
  type Message,
  type SystemMessage,
  type Tool,
} from "@earendil-works/pi-ai";

/**
 * The system prompt sections and tool declarations that a request starts
 * with, before the system messages of history change them.
 */
export type RequestPrefix = {
  sections: Readonly<Record<string, string>>;
  tools: Tool[];
};

/** Return a request prefix as the leading system message of a transcript. */
export function prefixSystemMessage(prefix: RequestPrefix): SystemMessage {
  return {
    role: "system",
    content: "",
    sections: { ...prefix.sections },
    toolsAdded: prefix.tools,
    timestamp: 0,
  };
}

/** Return the system prompt text of a request prefix. */
export function prefixSystemPrompt(prefix: RequestPrefix): string {
  return getSystemMessageText(prefixSystemMessage(prefix));
}

/**
 * Return the system prompt, tools and messages to send for this history.
 * Anthropic wants instructions that apply from the start in the system
 * prompt, so the system messages before the first assistant message fold
 * into `prefix`, and the cached prefix stays the same. With `all`, every
 * system message folds, for a model that takes no later system messages.
 */
export function foldLeadingSystemMessages<M extends Pick<Message, "role">>(
  prefix: RequestPrefix,
  history: readonly M[],
  { all = false }: { all?: boolean } = {},
): { systemPrompt: string; tools: Tool[]; messages: M[] } {
  const firstAssistant = history.findIndex(
    (message) => message.role === "assistant",
  );
  const end = all || firstAssistant === -1 ? history.length : firstAssistant;
  const leading = history
    .slice(0, end)
    .filter(
      (message): message is M & SystemMessage => message.role === "system",
    );
  const state = getCurrentSystemMessage([
    prefixSystemMessage(prefix),
    ...leading,
  ])!;
  // The prompt sections come first, as the leading prompt did before.
  const { content, ...sections } = state;
  return {
    systemPrompt: [
      getSystemMessageText({ ...sections, content: "" }),
      getSystemMessageText({ role: "system", content, timestamp: 0 }),
    ]
      .filter((text) => text.length > 0)
      .join("\n\n"),
    tools: state.toolsAdded ?? [],
    messages: history.filter(
      (message, index) => index >= end || message.role !== "system",
    ),
  };
}
