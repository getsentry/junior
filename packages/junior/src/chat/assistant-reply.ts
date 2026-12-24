import type { AssistantMessage } from "@earendil-works/pi-ai";
import { markdownNodes, parseMarkdown } from "@sentry/junior-plugin-api";
import { isLegacyNoReplyMarker } from "@/chat/no-reply";
import { extractAssistantText } from "@/chat/pi/transcript";

const THINKING_XML_BLOCK_PATTERN =
  // oxlint-disable-next-line junior/no-prompt-tag-matching
  /[ \t]*<thinking\b[^>]*>[\s\S]*?<\/thinking>[ \t]*(?:\r?\n)?/gi;

type ReplyDecision =
  | { kind: "deliver"; text: string }
  | { kind: "empty" }
  | { kind: "suppress" };

function isClosedFence(source: string): boolean {
  const opener = source.trimStart();
  const marker = opener.startsWith("```")
    ? "`"
    : opener.startsWith("~~~")
      ? "~"
      : undefined;
  const lastLine = source.lastIndexOf("\n");
  let closer = lastLine < 0 ? "" : source.slice(lastLine + 1).trim();
  while (closer.startsWith(">")) closer = closer.slice(1).trimStart();
  return (
    marker !== undefined &&
    closer.length >= 3 &&
    closer === marker.repeat(closer.length)
  );
}

function fencedCodeRanges(text: string): [number, number][] {
  return markdownNodes(parseMarkdown(text), ["code"]).flatMap(
    ({ position }): [number, number][] => {
      const start = position?.start.offset ?? 0;
      const end = position?.end.offset ?? 0;
      return isClosedFence(text.slice(start, end)) ? [[start, end]] : [];
    },
  );
}

export function sanitizeAssistantText(text: string): string {
  if (text.search(THINKING_XML_BLOCK_PATTERN) < 0) return text.trim();
  let result = "";
  let cursor = 0;
  for (const [start, end] of fencedCodeRanges(text)) {
    result += text.slice(cursor, start).replace(THINKING_XML_BLOCK_PATTERN, "");
    result += text.slice(start, end);
    cursor = end;
  }
  return (
    result + text.slice(cursor).replace(THINKING_XML_BLOCK_PATTERN, "")
  ).trim();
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
