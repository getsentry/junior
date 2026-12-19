import { escapeTagTextAndQuotes } from "@sentry/junior-plugin-api";
import type { AgentHistoryEntry } from "@/core/history/read";
import type { PiMessage } from "@/core/model/pi-messages";
import { stripRuntimeTurnContext } from "@/chat/pi/transcript";
import { estimateMessagesTokens } from "@/chat/services/token-estimate";

const RAW_TAIL_TOKENS = 20_000;
export const SEGMENT_TOKENS = 16_000;
const MAX_SEGMENTS_PER_TURN = 12;

export interface SourceEntry {
  message: PiMessage;
  authority: "instruction" | "context" | undefined;
  seq: number;
  tokens: number;
}

export function sourceEntries(
  entries: readonly AgentHistoryEntry[],
  turnId: string,
  afterSeq: number,
  modelId: string,
): SourceEntry[] {
  let turnEnd = entries.length - 1;
  while (turnEnd >= 0 && entries[turnEnd]!.turnId !== turnId) {
    turnEnd -= 1;
  }
  return entries.slice(0, turnEnd + 1).flatMap((entry) => {
    if (entry.seq <= afterSeq) return [];
    const role = entry.message.role;
    if (role !== "user" && role !== "assistant" && role !== "toolResult") {
      return [];
    }
    return stripRuntimeTurnContext([entry.message]).map((message) => ({
      message,
      authority: authorityOf(entry.item),
      seq: entry.seq,
      tokens: estimateMessagesTokens([message], modelId),
    }));
  });
}

function authorityOf(
  item: AgentHistoryEntry["item"],
): SourceEntry["authority"] {
  if (item.type !== "user_message") return undefined;
  const authority = item.provenance["authority"];
  return authority === "instruction" || authority === "context"
    ? authority
    : undefined;
}

function partText(part: unknown): string | undefined {
  if (!part || typeof part !== "object" || !("type" in part)) return undefined;
  if (part.type === "text" && "text" in part && typeof part.text === "string") {
    return part.text;
  }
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

function messageText(message: PiMessage): string | undefined {
  const content = "content" in message ? message.content : undefined;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return undefined;
  const parts: string[] = [];
  for (const part of content) {
    const text = partText(part);
    if (text === undefined) return undefined;
    parts.push(text);
  }
  return parts.join("\n");
}

function readable(entry: SourceEntry): boolean {
  return (
    entry.tokens <= SEGMENT_TOKENS && messageText(entry.message) !== undefined
  );
}

function safeBoundary(entries: readonly SourceEntry[], index: number): boolean {
  const message = entries[index]?.message;
  if (message?.role === "assistant") {
    return !message.content.some((part) => part.type === "toolCall");
  }
  if (message?.role === "toolResult") {
    return entries[index + 1]?.message.role !== "toolResult";
  }
  return false;
}

export function pendingSegments(
  entries: readonly SourceEntry[],
): SourceEntry[][] {
  const unreadable = entries.findIndex((entry) => !readable(entry));
  const eligible = unreadable < 0 ? entries : entries.slice(0, unreadable);
  const total = eligible.reduce((sum, entry) => sum + entry.tokens, 0);
  if (total <= RAW_TAIL_TOKENS + SEGMENT_TOKENS) return [];

  let tail = 0;
  let end = -1;
  for (let index = eligible.length - 1; index > 0; index -= 1) {
    tail += eligible[index]!.tokens;
    if (tail >= RAW_TAIL_TOKENS && safeBoundary(eligible, index - 1)) {
      end = index;
      break;
    }
  }
  const segments: SourceEntry[][] = [];
  let start = 0;
  while (start < end && segments.length < MAX_SEGMENTS_PER_TURN) {
    let tokens = 0;
    let split = -1;
    for (let index = start; index < end; index += 1) {
      tokens += eligible[index]!.tokens;
      if (tokens > SEGMENT_TOKENS) break;
      if (safeBoundary(eligible, index)) split = index + 1;
    }
    if (split < 0) break;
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
      const text = escapeTagTextAndQuotes(messageText(entry.message) ?? "");
      return `${time} ${roleLabel(entry)}: ${text}`;
    })
    .join("\n\n");
}
