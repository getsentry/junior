import type { AppContext } from "@/app/context-types";
import type { PluginMarkdownFormat } from "@/chat/plugins/format-markdown";
import { fenceAfterLine, type CodeFence } from "@/chat/slack-format/code-fence";
import {
  isTableRow,
  normalizeSlackReplyMarkdown,
} from "@/chat/slack/reply-markdown";

const MAX_INLINE_CHARS = 4000;

const MAX_FENCE_OPENER_CHARS = 100;

function openFenceAtEnd(
  text: string,
): (CodeFence & { empty: boolean }) | undefined {
  let open: CodeFence | undefined;
  let empty = false;
  for (const line of text.split("\n")) {
    const next = fenceAfterLine(open, line);
    empty = next !== open;
    open = next;
  }
  return open && open.opener.length <= MAX_FENCE_OPENER_CHARS
    ? { ...open, empty }
    : undefined;
}

function findSplitIndex(text: string, maxChars: number, after = 0): number {
  const bounded = text.slice(0, maxChars);
  const newlineIndex = bounded.lastIndexOf("\n");
  if (newlineIndex > after) {
    return newlineIndex;
  }

  const spaceIndex = bounded.lastIndexOf(" ");
  if (spaceIndex > after) {
    return spaceIndex;
  }

  return /[\uD800-\uDBFF]$/.test(bounded) ? maxChars - 1 : maxChars;
}

function takePrefix(
  text: string,
  maxChars: number,
): { prefix: string; rest: string } {
  const prefix =
    text.slice(0, findSplitIndex(text, maxChars)).trimEnd() ||
    text.slice(0, maxChars);
  return { prefix, rest: text.slice(prefix.length).trimStart() };
}

function splitOutsideTable(
  text: string,
  prefix: string,
  rest: string,
): { chunk: string; rest: string } {
  const lines = prefix.split("\n");
  const gap = text.slice(prefix.length, text.length - rest.length);
  if (
    !isTableRow(lines.at(-1) ?? "") ||
    !isTableRow(rest) ||
    /\n\s*\n/.test(gap)
  ) {
    return { chunk: prefix, rest };
  }

  let start = lines.length - 1;
  while (start > 0 && isTableRow(lines[start - 1] ?? "")) {
    start--;
  }
  const before = lines.slice(0, start).join("\n").trimEnd();
  const table = lines.slice(start);
  if (before) {
    return { chunk: before, rest: `${table.join("\n")}\n${rest}` };
  }
  if (table.length <= 2) {
    return { chunk: prefix, rest };
  }
  return { chunk: prefix, rest: `${table.slice(0, 2).join("\n")}\n${rest}` };
}

function takeChunk(text: string): { chunk: string; rest: string } {
  const full = takePrefix(text, MAX_INLINE_CHARS);
  const fence = openFenceAtEnd(full.prefix);
  if (!fence) {
    return splitOutsideTable(text, full.prefix, full.rest);
  }

  const maxChars = MAX_INLINE_CHARS - fence.marker.length - 1;
  const { prefix, rest } = takePrefix(text, maxChars);
  const open = openFenceAtEnd(prefix);
  if (!open) {
    return { chunk: prefix, rest };
  }

  let end = prefix.length;
  if (open.empty) {
    const before = prefix.slice(0, prefix.lastIndexOf("\n") + 1).trimEnd();
    if (before) {
      return { chunk: before, rest: text.slice(before.length).trimStart() };
    }
    end = findSplitIndex(text, maxChars, end + 1);
  }

  const chunk = `${text.slice(0, end)}\n${open.marker}`;
  const code = text.slice(end).replace(/^\n/, "");
  const nextLine = code.split("\n", 1)[0] ?? "";
  return fenceAfterLine(open, nextLine)
    ? { chunk, rest: `${open.opener}\n${code}` }
    : { chunk, rest: code.slice(nextLine.length).trimStart() };
}

export function splitSlackText(text: string, maxChars: number): string[] {
  const pieces: string[] = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    const { prefix, rest } = takePrefix(remaining, maxChars);
    pieces.push(prefix);
    remaining = rest;
  }
  if (remaining) {
    pieces.push(remaining);
  }
  return pieces;
}

export function splitSlackReplyText(
  app: Pick<AppContext, "config" | "plugins">,
  text: string,
  format?: PluginMarkdownFormat,
): string[] {
  const chunks: string[] = [];
  let remaining = normalizeSlackReplyMarkdown(app, text, format);
  while (remaining.length > MAX_INLINE_CHARS) {
    const { chunk, rest } = takeChunk(remaining);
    chunks.push(chunk);
    remaining = rest;
  }
  if (remaining) {
    chunks.push(remaining);
  }
  return chunks;
}

export const slackOutputPolicy = {
  maxInlineChars: MAX_INLINE_CHARS,
};
