import type { AgentMessage } from "@earendil-works/pi-agent-core";
import type { JsonObject, JsonValue, ToolCall } from "@earendil-works/pi-ai";
import { SHOW_HTML_PAGE_TOOL_NAME } from "@/chat/html-pages/tool-support";

export const OMITTED_HTML_PAGE =
  "[Omitted after the page was shown. Read it with loadAttachment and the attachment id in this call's result.]";

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function withoutHtml(args: JsonObject): JsonObject | undefined {
  return typeof args["html"] === "string" && args["html"] !== OMITTED_HTML_PAGE
    ? { ...args, html: OMITTED_HTML_PAGE }
    : undefined;
}

function omittedArguments(call: ToolCall): ToolCall["arguments"] | undefined {
  if (call.name === SHOW_HTML_PAGE_TOOL_NAME) {
    return withoutHtml(call.arguments);
  }
  const inner = call.arguments["arguments"];
  if (
    call.name !== "executeTool" ||
    call.arguments["tool_name"] !== SHOW_HTML_PAGE_TOOL_NAME ||
    !isJsonObject(inner)
  ) {
    return undefined;
  }
  const omitted = withoutHtml(inner);
  return omitted ? { ...call.arguments, arguments: omitted } : undefined;
}

export function omitShownHtmlPages<M extends AgentMessage>(messages: M[]): M[] {
  const lastPrompt = messages
    .map((message) => message.role)
    .lastIndexOf("user");
  const shown = new Set(
    messages.flatMap((message) =>
      message.role === "toolResult" && !message.isError
        ? [message.toolCallId]
        : [],
    ),
  );
  return messages.map((message, index) => {
    if (index > lastPrompt || message.role !== "assistant") return message;
    let changed = false;
    const content = message.content.map((block) => {
      if (block.type !== "toolCall" || !shown.has(block.id)) return block;
      const args = omittedArguments(block);
      if (!args) return block;
      changed = true;
      return { ...block, arguments: args };
    });
    return changed ? { ...message, content } : message;
  });
}
