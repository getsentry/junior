import * as z from "zod";
import type { ThreadEvent } from "@/threads/history";
import { RUNTIME_CONTEXT_TEXT_STARTS } from "@/chat/pi/transcript";

export function threadEventText(
  data: ThreadEvent["data"],
  options: {
    writtenOnly?: boolean;
  } = {},
): string | undefined {
  switch (data.type) {
    case "user_message":
    case "assistant_message":
    case "tool_result":
      return contentText(data["content"], options.writtenOnly ?? false);
    case "message":
    case "message_updated":
      return data.text;
    default:
      return undefined;
  }
}

export interface ThreadEventToolCall {
  id: string;
  name: string;
  arguments: Record<string, unknown>;
}

const toolCallPartSchema = z.object({
  type: z.literal("toolCall"),
  id: z.string(),
  name: z.string(),
  arguments: z.record(z.string(), z.unknown()).optional(),
});

export function threadEventToolCalls(
  data: ThreadEvent["data"],
): ThreadEventToolCall[] {
  const content = data.type === "assistant_message" ? data["content"] : [];
  if (!Array.isArray(content)) return [];
  return content.flatMap((part) => {
    const parsed = toolCallPartSchema.safeParse(part);
    return parsed.success
      ? [
          {
            id: parsed.data.id,
            name: parsed.data.name,
            arguments: parsed.data.arguments ?? {},
          },
        ]
      : [];
  });
}

function contentText(content: unknown, writtenOnly: boolean): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => contentPartText(part, writtenOnly))
    .filter((text) => text !== "")
    .join("\n");
}

const contentPartSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("text"), text: z.string() }),
  z.object({ type: z.literal("image"), mimeType: z.string().optional() }),
  z.object({
    type: z.literal("toolCall"),
    name: z.unknown(),
    arguments: z.unknown(),
  }),
]);

function contentPartText(part: unknown, writtenOnly: boolean): string {
  const parsed = contentPartSchema.safeParse(part);
  if (!parsed.success) return "";
  const value = parsed.data;
  switch (value.type) {
    case "text":
      return writtenOnly &&
        RUNTIME_CONTEXT_TEXT_STARTS.some((start) =>
          value.text.startsWith(start),
        )
        ? ""
        : value.text;
    case "image":
      return `[image: ${value.mimeType ?? "unknown type"}]`;
    case "toolCall":
      return writtenOnly
        ? ""
        : `[tool call: ${String(value.name)} ${JSON.stringify(value.arguments ?? {})}]`;
  }
}
