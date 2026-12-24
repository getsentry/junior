import { escapeTagTextAndQuotes } from "@sentry/junior-plugin-api";
import type { DistillableHistory } from "@/chat/core-hooks/core-registration";
import type { PiMessage } from "@/core/model/pi-messages";
import { isCompactionSummaryText } from "@/chat/pi/context-compaction-marker";
import { stripRuntimeTurnContext } from "@/chat/pi/transcript";
import { threadEventPointer } from "@/chat/compaction/tool-result-trimming";
import {
  estimateMessagesTokens,
  textCharsForTokens,
} from "@/chat/pi/token-estimate";
import type { Segment } from "./segments";

const SEGMENT_TOKENS = 16_000;
const MAX_ENTRY_CHARS = textCharsForTokens(SEGMENT_TOKENS);

export interface SourceEntry {
  message: PiMessage;
  authority: "instruction" | "context" | undefined;
  seq: number;
  tokens: number;
}

export function sourceEntries({
  entries,
  modelId,
}: Pick<DistillableHistory, "entries" | "modelId">): SourceEntry[] {
  return entries.flatMap(({ message: stored, provenance, seq }) => {
    if (stored.role === "system") return [];
    return stripRuntimeTurnContext([stored]).map((message) => ({
      message,
      authority: provenance?.authority,
      seq,
      tokens: estimateMessagesTokens([message], modelId),
    }));
  });
}

export function totalTokens(entries: readonly SourceEntry[]): number {
  return entries.reduce((sum, entry) => sum + entry.tokens, 0);
}

function partText(part: unknown, seq: number): string | undefined {
  if (!part || typeof part !== "object" || !("type" in part)) return undefined;
  if (part.type === "text" && "text" in part && typeof part.text === "string") {
    return part.text;
  }
  if (part.type === "image") return `[Image not read: seq ${seq}]`;
  if (
    part.type === "thinking" &&
    "thinking" in part &&
    typeof part.thinking === "string"
  ) {
    return `Thinking: ${part.thinking}`;
  }
  if (
    part.type === "toolCall" &&
    "id" in part &&
    typeof part.id === "string" &&
    "name" in part &&
    typeof part.name === "string" &&
    "arguments" in part
  ) {
    return `Called ${part.name} (${part.id}): ${JSON.stringify(part.arguments)}`;
  }
  return undefined;
}

function entryText({ message, seq }: SourceEntry): string | undefined {
  const content = "content" in message ? message.content : undefined;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const part of content) {
    const text = partText(part, seq);
    if (text === undefined) return undefined;
    parts.push(text);
  }
  return parts.join("\n");
}

export function summaryEntry(
  entries: readonly SourceEntry[],
  replacementSeq: number | undefined,
): { index: number; text: string } | undefined {
  for (const [index, entry] of entries.entries()) {
    if (entry.seq !== replacementSeq) continue;
    const text = entryText(entry);
    if (text !== undefined && isCompactionSummaryText(text)) {
      return { index, text };
    }
  }
  return undefined;
}

export function entriesAfterSummary(
  entries: readonly SourceEntry[],
  replacementSeq: number | undefined,
): SourceEntry[] {
  return entries.slice(
    (summaryEntry(entries, replacementSeq)?.index ?? -1) + 1,
  );
}

export function unreadEntries(
  entries: readonly SourceEntry[],
  replacementSeq: number | undefined,
  segments: readonly Pick<Segment, "lastSeq">[],
): SourceEntry[] {
  const lastSeq = segments.at(-1)?.lastSeq ?? -1;
  return entriesAfterSummary(entries, replacementSeq).filter(
    ({ seq }) => seq > lastSeq,
  );
}

function cutMiddle(text: string, seq: number): string {
  const cutChars = text.length - MAX_ENTRY_CHARS;
  if (cutChars <= 0) return text;
  const edge = MAX_ENTRY_CHARS / 2;
  return [
    text.slice(0, edge),
    `[${cutChars.toLocaleString("en-US")} chars not read. Full text: ${threadEventPointer(seq)}]`,
    text.slice(-edge),
  ].join("\n");
}

function safeBoundary(entries: readonly SourceEntry[], index: number): boolean {
  const message = entries[index]?.message;
  if (message?.role === "assistant") {
    return !message.content.some((part) => part.type === "toolCall");
  }
  if (message?.role === "toolResult") {
    const next = entries[index + 1];
    return next !== undefined && next.message.role !== "toolResult";
  }
  return false;
}

export function pendingSegments(
  entries: readonly SourceEntry[],
): SourceEntry[][] {
  const unreadable = entries.findIndex(
    (entry) => entryText(entry) === undefined,
  );
  const eligible = unreadable < 0 ? entries : entries.slice(0, unreadable);
  const lastIndexes = new Map(
    entries.map((entry, index) => [entry.seq, index]),
  );
  const segments: SourceEntry[][] = [];
  let start = 0;
  while (totalTokens(eligible.slice(start)) >= SEGMENT_TOKENS) {
    let tokens = 0;
    let split = start;
    for (let index = start; index < eligible.length; index += 1) {
      tokens += eligible[index]!.tokens;
      if (tokens > SEGMENT_TOKENS && split > start) break;
      if (
        safeBoundary(entries, index) &&
        lastIndexes.get(eligible[index]!.seq) === index
      ) {
        split = index + 1;
      }
    }
    if (split === start) break;
    segments.push(eligible.slice(start, split));
    start = split;
  }
  return segments;
}

function roleLabel(entry: SourceEntry): string {
  const { message } = entry;
  if (message.role === "toolResult") {
    return `tool result (${message.toolName}, call ${message.toolCallId}${message.isError ? ", error" : ""})`;
  }
  if (message.role === "assistant") return "assistant";
  return entry.authority === "instruction" ? "user instruction" : "context";
}

export function renderSegment(entries: readonly SourceEntry[]): string {
  return entries
    .map((entry) => {
      const time = new Date(entry.message.timestamp).toISOString();
      const text = escapeTagTextAndQuotes(
        cutMiddle(entryText(entry) ?? "", entry.seq),
      );
      return `${time} seq ${entry.seq} ${roleLabel(entry)}: ${text}`;
    })
    .join("\n\n");
}
