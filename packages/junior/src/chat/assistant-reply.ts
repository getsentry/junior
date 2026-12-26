import type { AssistantMessage } from "@earendil-works/pi-ai";
import { isLegacyNoReplyMarker } from "@/chat/no-reply";
import { extractAssistantText } from "@/chat/pi/transcript";
import { stripThinking } from "@/core/turn/thinking-text";

type ReplyDecision =
  | { kind: "deliver"; text: string }
  | { kind: "empty" }
  | { kind: "suppress" };

export function sanitizeAssistantText(text: string): string {
  return stripThinking(text).trim();
}

export function decideReply(message: AssistantMessage): ReplyDecision {
  if (message.content.some((part) => part.type === "toolCall")) {
    return { kind: "suppress" };
  }

  const text = sanitizeAssistantText(extractAssistantText(message));
  if (!text) return { kind: "empty" };
  if (isLegacyNoReplyMarker(text)) {
    return { kind: "suppress" };
  }
  return { kind: "deliver", text };
}

export function getAssistantReplyText(
  message: AssistantMessage,
): string | undefined {
  const decision = decideReply(message);
  return decision.kind === "deliver" ? decision.text : undefined;
}
