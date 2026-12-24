import type { AppContext } from "@/app/context-types";
import type { PluginMarkdownFormat } from "@/chat/plugins/format-markdown";
import { applyPluginFormatMarkdown } from "@/chat/plugins/format-markdown";
import {
  wrapBareReferences,
  wrapBareSlackUserIds,
} from "@/chat/slack-format/mrkdwn";

const LIST_ITEM_PATTERN = /^[-*•]\s|^\d+\.\s/;

export function isTableRow(line: string): boolean {
  return line.trimStart().startsWith("|");
}

function bulletListFollowUpParagraphs(text: string): string {
  const lines = text.split("\n");
  let inCodeBlock = false;
  let inList = false;

  for (const [i, line] of lines.entries()) {
    const trimmed = line.trimStart();
    const isFence = trimmed.startsWith("```");
    if (!inCodeBlock && trimmed && trimmed.length === line.length) {
      inList = LIST_ITEM_PATTERN.test(line);
    } else if (
      !inCodeBlock &&
      inList &&
      trimmed &&
      !isFence &&
      lines[i - 1]?.trim() === "" &&
      !LIST_ITEM_PATTERN.test(trimmed) &&
      !isTableRow(trimmed)
    ) {
      lines[i] = `${line.slice(0, line.length - trimmed.length)}- ${trimmed}`;
    }
    if (isFence) {
      inCodeBlock = !inCodeBlock;
    }
  }

  return lines.join("\n");
}

export function ensureBlockSpacing(text: string): string {
  const lines = text.split("\n");
  const result: string[] = [];
  let inCodeBlock = false;

  for (const line of lines) {
    const isCodeFence = line.trimStart().startsWith("```");

    if (isCodeFence) {
      if (!inCodeBlock) {
        const prev = result.length > 0 ? result[result.length - 1] : undefined;
        if (prev !== undefined && prev.trim() !== "") {
          result.push("");
        }
      }
      inCodeBlock = !inCodeBlock;
      result.push(line);
      continue;
    }

    if (inCodeBlock) {
      result.push(line);
      continue;
    }

    const prev = result.length > 0 ? result[result.length - 1] : undefined;
    const isListItem = LIST_ITEM_PATTERN.test(line.trimStart());
    const isListContinuation =
      prev !== undefined &&
      !isListItem &&
      /^\s/.test(line) &&
      (/^\s/.test(prev) || LIST_ITEM_PATTERN.test(prev));
    if (
      prev !== undefined &&
      prev.trim() !== "" &&
      line.trim() !== "" &&
      !isListContinuation &&
      !(LIST_ITEM_PATTERN.test(prev.trimStart()) && isListItem) &&
      !(isTableRow(prev) && isTableRow(line))
    ) {
      result.push("");
    }

    result.push(line);
  }

  return result.join("\n");
}

export function normalizeSlackReplyMarkdown(
  app: Pick<AppContext, "config" | "plugins">,
  text: string,
  format?: PluginMarkdownFormat,
): string {
  let normalized = applyPluginFormatMarkdown(
    app,
    wrapBareSlackUserIds(text),
    format,
  )
    .replace(/\r\n?/g, "\n")
    .replace(/[ \t]+$/gm, "");
  normalized = wrapBareReferences(normalized);
  normalized = ensureBlockSpacing(normalized);
  normalized = bulletListFollowUpParagraphs(normalized);
  return normalized.replace(/\n{3,}/g, "\n\n").trim();
}
