import type { AssistantMessage } from "@earendil-works/pi-ai";
import { and, asc, eq, like } from "drizzle-orm";
import { piMessageFromHistoryItem } from "@/core/history/items";
import { agentHistoryFromRow } from "@/core/history/rows";
import type { EngineContext } from "@/core/engine-context";
import { stripThinking } from "@/core/turn/thinking-text";
import { juniorThreadEvents } from "@/db/schema/thread-events";

type EventRow = typeof juniorThreadEvents.$inferSelect;

const LEGACY_NO_REPLY_MARKERS: readonly string[] = [
  "[[NO_REPLY]]",
  "[[QUIET]]",
];

export function assistantVisibleText(message: AssistantMessage): string {
  return stripThinking(
    message.content
      .flatMap((part) => (part.type === "text" ? [part.text] : []))
      .join("\n"),
  ).trim();
}

export function assistantReplyText(
  message: AssistantMessage,
): string | undefined {
  if (message.content.some((part) => part.type === "toolCall")) {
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
