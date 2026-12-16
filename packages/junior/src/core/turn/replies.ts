import type { AssistantMessage } from "@earendil-works/pi-ai";
import { markdownNodes, parseMarkdown } from "@sentry/junior-plugin-api";
import { and, asc, eq, like } from "drizzle-orm";
import { piMessageFromHistoryItem } from "@/core/history/items";
import { agentHistoryFromRow } from "@/core/history/rows";
import type { EngineContext } from "@/core/engine-context";
import { juniorThreadEvents } from "@/db/schema/thread-events";

type EventRow = typeof juniorThreadEvents.$inferSelect;

const LEGACY_NO_REPLY_MARKERS: readonly string[] = [
  "[[NO_REPLY]]",
  "[[QUIET]]",
];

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

function stripThinking(text: string): string {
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

export function assistantVisibleText(message: AssistantMessage): string {
  return stripThinking(
    message.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n"),
  ).trim();
}

/** Text beside a tool call is part of that step's work. */
export function hasToolCall(message: AssistantMessage): boolean {
  return message.content.some((block) => block.type === "toolCall");
}

/**
 * The text that an assistant message delivers to a person, or undefined when
 * it is no reply. Text next to a tool call is the model working, not a reply.
 */
export function assistantReplyText(
  message: AssistantMessage,
): string | undefined {
  if (hasToolCall(message)) {
    return undefined;
  }
  const text = assistantVisibleText(message);
  return text && !LEGACY_NO_REPLY_MARKERS.includes(text) ? text : undefined;
}

export function turnEventKeyPrefix(turnId: string): string {
  return `step:${turnId}:`;
}

export function stepEventKey(
  turnId: string,
  stepSeq: number,
  index: number,
): string {
  return `${turnEventKeyPrefix(turnId)}${stepSeq}:${index}`;
}

export function promptEventKey(
  turnId: string,
  stepSeq: number,
  part: string,
): string {
  return `prompt:${turnId}:${stepSeq}:${part}`;
}

export function afterReplyEventKey(
  turnId: string,
  stepSeq: number,
  index: number,
): string {
  return `after:${turnId}:${stepSeq}:${index}`;
}

export function replyText(row: EventRow): string | undefined {
  if (row.type !== "assistant_message") {
    return undefined;
  }
  const data = agentHistoryFromRow(row);
  if (data.type !== "assistant_message") {
    return undefined;
  }
  const message = piMessageFromHistoryItem(data);
  return message.role === "assistant" ? assistantReplyText(message) : undefined;
}

export async function findTurnReplies(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
  turnId: string,
): Promise<EventRow[]> {
  const events = await executor
    .db()
    .select()
    .from(juniorThreadEvents)
    .where(
      and(
        eq(juniorThreadEvents.threadId, threadId),
        eq(juniorThreadEvents.type, "assistant_message"),
        like(
          juniorThreadEvents.idempotencyKey,
          `${turnEventKeyPrefix(turnId)}%`,
        ),
      ),
    )
    .orderBy(asc(juniorThreadEvents.seq));
  return events.filter((row) => replyText(row) !== undefined);
}
