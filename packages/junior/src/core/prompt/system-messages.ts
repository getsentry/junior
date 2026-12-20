import {
  getCurrentSystemMessage,
  getSystemMessageText,
  type Message,
} from "@earendil-works/pi-ai";

export const THREAD_SECTION_HEADING = "# This Thread";

const THREAD_SECTION_START = `\n\n${THREAD_SECTION_HEADING}\n`;

export function splitSystemPrompt(
  systemPrompt: string,
): { shared: string; thread: string } | undefined {
  const start = systemPrompt.lastIndexOf(THREAD_SECTION_START);
  return start === -1
    ? undefined
    : {
        shared: systemPrompt.slice(0, start),
        thread: systemPrompt.slice(start + 2),
      };
}

function withLeadingText(systemPrompt: string, leading: string): string {
  const split = splitSystemPrompt(systemPrompt);
  return (
    split ? [split.shared, leading, split.thread] : [systemPrompt, leading]
  )
    .filter((text) => text.length > 0)
    .join("\n\n");
}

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
      ? withLeadingText(systemPrompt, getSystemMessageText(leading))
      : systemPrompt,
    messages: history.filter(
      (message, index) => index >= end || message.role !== "system",
    ),
  };
}
