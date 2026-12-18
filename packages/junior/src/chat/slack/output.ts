import type { AppContext } from "@/app/context-types";
import type { PluginMarkdownFormat } from "@/chat/plugins/hooks/prompt";
// oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
import { isTableRow, normalizeSlackReplyMarkdown } from "@/chat/slack/mrkdwn";

const MAX_INLINE_CHARS = 4000;

type FenceContinuation = {
  closeSuffix: string;
  reopenPrefix: string;
};

function getFenceContinuation(text: string): FenceContinuation | null {
  let open:
    | {
        fence: string;
        openerLine: string;
      }
    | undefined;

  for (const line of text.split("\n")) {
    const trimmed = line.trimStart();
    const openerMatch = trimmed.match(/^(`{3,}|~{3,})(.*)$/);
    if (!openerMatch?.[1]) {
      continue;
    }

    if (!open) {
      open = {
        fence: openerMatch[1],
        openerLine: trimmed,
      };
      continue;
    }

    if (new RegExp(`^${open.fence}\\s*$`).test(trimmed)) {
      open = undefined;
    }
  }

  if (!open) {
    return null;
  }

  return {
    closeSuffix: text.endsWith("\n") ? open.fence : `\n${open.fence}`,
    reopenPrefix: `${open.openerLine}\n`,
  };
}

function findSplitIndex(text: string, maxChars: number): number {
  const bounded = text.slice(0, maxChars);
  const newlineIndex = bounded.lastIndexOf("\n");
  if (newlineIndex > 0) {
    return newlineIndex;
  }

  const spaceIndex = bounded.lastIndexOf(" ");
  if (spaceIndex > 0) {
    return spaceIndex;
  }

  return maxChars;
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
  let { prefix, rest } = takePrefix(text, MAX_INLINE_CHARS);
  let carryover = getFenceContinuation(prefix);
  if (!carryover) {
    return splitOutsideTable(text, prefix, rest);
  }

  ({ prefix, rest } = takePrefix(
    text,
    MAX_INLINE_CHARS - carryover.closeSuffix.length,
  ));
  carryover = getFenceContinuation(prefix);
  if (!carryover || !rest) {
    return { chunk: prefix, rest };
  }

  return {
    chunk: `${prefix}${carryover.closeSuffix}`,
    rest: `${carryover.reopenPrefix}${rest}`,
  };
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
