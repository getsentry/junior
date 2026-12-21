import type { AppContext } from "@/app/context-types";
import { truncateStatusText } from "@/chat/slack/status-format";
import {
  applyPluginFormatMarkdown,
  type PluginMarkdownFormat,
  // oxlint-disable-next-line import/no-cycle -- An existing cycle. The module structure plan removes it.
} from "@/chat/plugins/hooks/prompt";

export function escapeSlackMrkdwnText(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;");
}

function escapeSlackLinkUrl(url: string): string {
  return url
    .replaceAll("&", "&amp;")
    .replaceAll("<", "%3C")
    .replaceAll(">", "%3E");
}

export function formatSlackLink(url: string, label: string): string {
  return `<${escapeSlackLinkUrl(url)}|${escapeSlackMrkdwnText(label)}>`;
}

function readInlineCodeSpan(
  line: string,
  start: number,
): { text: string; end: number } | undefined {
  if (line[start] !== "`") {
    return undefined;
  }

  let n = 1;
  while (line[start + n] === "`") {
    n++;
  }

  const marker = "`".repeat(n);
  let search = start + n;

  while (search < line.length) {
    const close = line.indexOf(marker, search);
    if (close === -1) {
      return undefined;
    }
    const after = close + n;
    if (line[after] !== "`") {
      return { text: line.slice(start, after), end: after };
    }
    search = after + 1;
  }

  return undefined;
}

function readExistingSlackAngleToken(
  line: string,
  start: number,
): { text: string; end: number } | undefined {
  if (line[start] !== "<") {
    return undefined;
  }

  const close = line.indexOf(">", start + 1);
  if (close === -1) {
    return undefined;
  }

  const body = line.slice(start + 1, close);
  if (
    ["https://", "http://", "@", "#", "!"].some((prefix) =>
      body.startsWith(prefix),
    )
  ) {
    return { text: line.slice(start, close + 1), end: close + 1 };
  }

  return undefined;
}

function readMarkdownLink(
  line: string,
  start: number,
): { text: string; end: number } | undefined {
  if (line[start] !== "[") {
    return undefined;
  }

  const labelEnd = line.indexOf("](", start + 1);
  if (labelEnd === -1) {
    return undefined;
  }

  const destStart = labelEnd + 2;
  if (
    !line.startsWith("http://", destStart) &&
    !line.startsWith("https://", destStart)
  ) {
    return undefined;
  }

  const closeParens = line.indexOf(")", destStart);
  if (closeParens === -1) {
    return undefined;
  }

  return { text: line.slice(start, closeParens + 1), end: closeParens + 1 };
}

function hasUnmatchedClosingParen(text: string): boolean {
  let balance = 0;
  for (const ch of text) {
    if (ch === "(") balance++;
    else if (ch === ")") balance--;
  }
  return balance < 0;
}

function readBareUrl(
  line: string,
  start: number,
): { url: string; suffix: string; end: number } | undefined {
  let end = start;
  while (end < line.length) {
    const ch = line.charAt(end);
    if (
      /\s/.test(ch) ||
      ch === "<" ||
      ch === ">" ||
      ch === '"' ||
      ch === "`" ||
      ch === "|" ||
      ch === "*"
    ) {
      break;
    }
    end++;
  }

  if (end === start) {
    return undefined;
  }

  let raw = line.slice(start, end);
  let suffix = "";

  const peel = () => {
    suffix = raw.slice(-1) + suffix;
    raw = raw.slice(0, -1);
  };

  const shouldPeel = (): boolean =>
    raw.endsWith("_") ||
    /[.,!?;:]$/.test(raw) ||
    (raw.endsWith(")") && hasUnmatchedClosingParen(raw));

  while (raw.length > 0 && shouldPeel()) {
    peel();
  }

  const scheme = ["https://", "http://"].find((prefix) =>
    raw.startsWith(prefix),
  );
  if (!scheme || raw.length === scheme.length) {
    return undefined;
  }

  return { url: raw, suffix, end };
}

const BARE_SLACK_USER_ID_RE = /^@([UW](?=[A-Z0-9]*\d)[A-Z0-9]{8,})(?![\w])/;

function readBareSlackUserMention(
  line: string,
  start: number,
): { text: string; end: number } | undefined {
  if (line[start] !== "@" || /\w/.test(line[start - 1] ?? "")) {
    return undefined;
  }
  const match = BARE_SLACK_USER_ID_RE.exec(line.slice(start));
  if (!match) {
    return undefined;
  }
  return { text: `<@${match[1]}>`, end: start + match[0].length };
}

function wrapBareReferencesOnLine(line: string, urls: boolean): string {
  let result = "";
  let i = 0;

  while (i < line.length) {
    const codeSpan = readInlineCodeSpan(line, i);
    if (codeSpan) {
      result += codeSpan.text;
      i = codeSpan.end;
      continue;
    }

    const angleToken = readExistingSlackAngleToken(line, i);
    if (angleToken) {
      result += angleToken.text;
      i = angleToken.end;
      continue;
    }

    const mdLink = readMarkdownLink(line, i);
    if (mdLink) {
      result += mdLink.text;
      i = mdLink.end;
      continue;
    }

    const userMention = readBareSlackUserMention(line, i);
    if (userMention) {
      result += userMention.text;
      i = userMention.end;
      continue;
    }

    if (
      urls &&
      (line.startsWith("https://", i) || line.startsWith("http://", i))
    ) {
      const parsed = readBareUrl(line, i);
      if (parsed) {
        result += `<${parsed.url}>${parsed.suffix}`;
        i = parsed.end;
        continue;
      }
    }

    result += line[i];
    i++;
  }

  return result;
}

function wrapBareReferences(text: string, urls = true): string {
  const lines = text.split("\n");
  const out: string[] = [];
  let inCodeBlock = false;

  for (const line of lines) {
    if (line.trimStart().startsWith("```")) {
      inCodeBlock = !inCodeBlock;
      out.push(line);
      continue;
    }
    out.push(inCodeBlock ? line : wrapBareReferencesOnLine(line, urls));
  }

  return out.join("\n");
}

export function wrapBareSlackUserIds(text: string): string {
  return wrapBareReferences(text, false);
}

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

export function normalizeSlackStatusText(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) {
    return "";
  }
  return truncateStatusText(trimmed.replace(/(?:\.\s*)+$/, "").trim());
}

export function slackMention(userId: string): string {
  return `<@${userId}>`;
}

export const SLACK_USER_MENTION_RE = /<@([UW][A-Z0-9]+)(?:\|[^<>]*)?>/g;

export function labelSlackMentions(
  text: string,
  names: ReadonlyMap<string, string>,
): string {
  return text.replace(SLACK_USER_MENTION_RE, (mention: string, id: string) => {
    const name = names.get(id);
    return name ? `<@${id}|${name.replace(/[<>|]/g, "")}>` : mention;
  });
}

export function slackMentionedUserIds(text: string): string[] {
  return [
    ...new Set([...text.matchAll(SLACK_USER_MENTION_RE)].map((m) => m[1]!)),
  ];
}
