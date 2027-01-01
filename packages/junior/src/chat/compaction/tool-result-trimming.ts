import type { PiMessage } from "@/core/model/pi-messages";
import { hasTurnInput } from "@/chat/pi/transcript";

const MAX_KEPT_RESULT_CHARS = 2_000;
const MAX_KEPT_ERROR_CHARS = 8_000;
const EDGE_CHARS = 500;

export interface TrimmableEntry {
  message: PiMessage;
  sourceEventSeq?: number | undefined;
}

export interface ToolResultTrimming {
  trimmedResults: number;
  removedChars: number;
}

interface ToolResultPart {
  type?: unknown;
  text?: unknown;
}

function role(message: PiMessage): unknown {
  return (message as { role?: unknown }).role;
}

function resultParts(message: PiMessage): ToolResultPart[] {
  const content = (message as { content?: unknown }).content;
  return Array.isArray(content) ? (content as ToolResultPart[]) : [];
}

function resultText(parts: ToolResultPart[]): string {
  return parts
    .map((part) =>
      part.type === "text" && typeof part.text === "string" ? part.text : "",
    )
    .join("\n");
}

export function threadEventPointer(seq: number): string {
  return `readThreadEvent({ seq: ${seq} })`;
}

function clearedText(toolName: string, text: string, seq: number): string {
  return [
    `[Tool result cleared to save context: ${toolName}, ${text.length.toLocaleString("en-US")} chars. Full result: ${threadEventPointer(seq)}`,
    "First 500 chars:",
    text.slice(0, EDGE_CHARS),
    "Last 500 chars:",
    `${text.slice(-EDGE_CHARS)}]`,
  ].join("\n");
}

function trimResult(
  message: PiMessage,
  seq: number,
): { message: PiMessage; removedChars: number } | undefined {
  const parts = resultParts(message);
  const text = resultText(parts);
  const hasImage = parts.some((part) => part.type === "image");
  const isError = (message as { isError?: unknown }).isError === true;
  const keptChars = isError ? MAX_KEPT_ERROR_CHARS : MAX_KEPT_RESULT_CHARS;
  const clearText = text.length > keptChars;
  if (!clearText && !hasImage) {
    return undefined;
  }
  const toolName = String(
    (message as { toolName?: unknown }).toolName ?? "tool",
  );
  const content = clearText
    ? [{ type: "text", text: clearedText(toolName, text, seq) }]
    : parts.map((part) =>
        part.type === "image"
          ? { type: "text", text: `[image cleared: ${toolName}, seq ${seq}]` }
          : part,
      );
  if (clearText && hasImage) {
    content.push({
      type: "text",
      text: `[image cleared: ${toolName}, seq ${seq}]`,
    });
  }
  return {
    message: { ...message, content } as PiMessage,
    removedChars: Math.max(0, text.length - resultText(content).length),
  };
}

export function trimToolResults<T extends TrimmableEntry>(
  entries: T[],
): { entries: T[]; trimming: ToolResultTrimming } {
  let latestInstructionIndex = -1;
  for (const [index, entry] of entries.entries()) {
    if (hasTurnInput(entry.message)) latestInstructionIndex = index;
  }
  const trimming: ToolResultTrimming = { trimmedResults: 0, removedChars: 0 };
  const trimmed = entries.map((entry, index) => {
    if (
      index > latestInstructionIndex ||
      role(entry.message) !== "toolResult" ||
      entry.sourceEventSeq === undefined
    ) {
      return entry;
    }
    const result = trimResult(entry.message, entry.sourceEventSeq);
    if (!result) {
      return entry;
    }
    trimming.trimmedResults += 1;
    trimming.removedChars += result.removedChars;
    return { ...entry, message: result.message };
  });
  return { entries: trimmed, trimming };
}
