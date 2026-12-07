import * as z from "zod";
import type { ConversationEvent } from "@/conversations/history";
import { RUNTIME_CONTEXT_TEXT_STARTS } from "@/chat/pi/transcript";

/**
 * The text of a message or agent history event as the model saw it, or
 * undefined for other event types. Model reasoning, signatures, usage, and
 * provider metadata are never part of it.
 */
export function conversationEventText(
  data: ConversationEvent["data"],
  options: {
    /** Leave out runtime context parts, which are not a person's words. */
    omitRuntimeContext?: boolean;
  } = {},
): string | undefined {
  switch (data.type) {
    case "user_message":
    case "assistant_message":
    case "tool_result":
      return contentText(data["content"], options.omitRuntimeContext ?? false);
    case "message":
    case "message_updated":
      return data.text;
    default:
      return undefined;
  }
}

function contentText(content: unknown, omitRuntimeContext: boolean): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => contentPartText(part, omitRuntimeContext))
    .filter((text) => text !== "")
    .join("\n");
}

// Thinking blocks and unknown parts do not parse, so they are not returned.
const contentPartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("image"), mimeType: z.string().optional() }),
  z.object({
    type: z.literal("toolCall"),
    name: z.unknown(),
    arguments: z.unknown(),
  }),
]);

function contentPartText(part: unknown, omitRuntimeContext: boolean): string {
  const parsed = contentPartSchema.safeParse(part);
  if (!parsed.success) return "";
  const value = parsed.data;
  switch (value.type) {
    case "text":
      return omitRuntimeContext &&
        RUNTIME_CONTEXT_TEXT_STARTS.some((start) =>
          value.text.startsWith(start),
        )
        ? ""
        : value.text;
    case "image":
      return `[image: ${value.mimeType ?? "unknown type"}]`;
    case "toolCall":
      return `[tool call: ${String(value.name)} ${JSON.stringify(value.arguments ?? {})}]`;
  }
}
