import { markdownNodes, parseMarkdown } from "@sentry/junior-plugin-api";

const THINKING_BLOCK_PATTERN =
  // oxlint-disable-next-line junior/no-prompt-tag-matching
  /[ \t]*<thinking\b[^>]*>[\s\S]*?<\/thinking>[ \t]*(?:\r?\n)?/gi;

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

export function stripThinking(text: string): string {
  if (text.search(THINKING_BLOCK_PATTERN) < 0) return text;
  let result = "";
  let cursor = 0;
  for (const { position } of markdownNodes(parseMarkdown(text), ["code"])) {
    const start = position?.start.offset ?? 0;
    const end = position?.end.offset ?? 0;
    if (!isClosedFence(text.slice(start, end))) {
      continue;
    }
    result += text.slice(cursor, start).replace(THINKING_BLOCK_PATTERN, "");
    result += text.slice(start, end);
    cursor = end;
  }
  return result + text.slice(cursor).replace(THINKING_BLOCK_PATTERN, "");
}
