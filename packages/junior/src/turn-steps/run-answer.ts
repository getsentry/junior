// The answer of an Automation run's Event Turn, as main's worker handles it
// at the Turn's end: `reply` posts to the Conversation's Location, and
// `reportBlocked` blocks the Automation. The run's dispatch Turn answers
// through its dispatch outcome instead.
import { randomUUID } from "node:crypto";
import {
  exactDestinationKey,
  type Destination,
} from "@sentry/junior-plugin-api";
import { and, asc, eq } from "drizzle-orm";
import { blockRunAutomation } from "@/chat/automations/block-run";
import { readTurnAnswer } from "@/chat/turn-answer";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { piMessageFromHistoryItem } from "@/core/history/items";
import { agentHistoryFromRow } from "@/core/history/rows";
import { findTurnSource } from "@/core/turn/inbox";
import { findTurn } from "@/core/turn/state";
import {
  juniorConversationEvents,
  juniorConversations,
  juniorTurnOutbox,
} from "@/db/schema";
import { readTurnConversation } from "./turn-behavior";

type EventRow = typeof juniorConversationEvents.$inferSelect;

type AnswerRow = Pick<EventRow, "type" | "schemaVersion" | "payload">;

// The `reply` that a tool result event records, if it is one.
function eventReply(row: AnswerRow) {
  if (row.type !== "tool_result") {
    return undefined;
  }
  const data = agentHistoryFromRow(row);
  const answer =
    data.type === "tool_result"
      ? readTurnAnswer([piMessageFromHistoryItem(data)])
      : undefined;
  return answer && "reply" in answer ? answer.reply : undefined;
}

/** The text of a `reply` answer's event, or undefined for any other event. */
export function runAnswerReplyText(row: AnswerRow): string | undefined {
  return eventReply(row)?.text;
}

/**
 * Handles the answer of a completed Event Turn on a gated Conversation. A
 * `reply` gets an outbox row to the Conversation's Slack Location, so a
 * detached Conversation skips it as it skips any Event reply. A rerun adds
 * no second row, and the Automation stores its block once.
 */
export async function recordRunAnswer(
  engineCtx: Pick<EngineContext, "executor">,
  message: { conversationId: string; turnId: string },
): Promise<void> {
  const { executor } = engineCtx;
  const [turn, source] = await Promise.all([
    findTurn(engineCtx, message.turnId),
    findTurnSource(engineCtx, message.turnId),
  ]);
  if (turn?.state !== "completed" || source?.kind !== "event") {
    return;
  }
  const { behavior } = await readTurnConversation(engineCtx, turn, { source });
  if (!behavior.gated) {
    return;
  }
  const answer = readTurnAnswer(
    await loadTurnAgentHistory(engineCtx, turn.turnId),
  );
  if (answer && "blocked" in answer) {
    if (behavior.tools.reportBlocked === "automation") {
      await blockRunAutomation(turn.conversationId, answer.blocked);
    }
    return;
  }
  if (!answer || !("reply" in answer)) {
    return;
  }
  const { toolCallId } = answer.reply;
  const row = (
    await executor
      .db()
      .select()
      .from(juniorConversationEvents)
      .where(
        and(
          eq(juniorConversationEvents.turnId, turn.turnId),
          eq(juniorConversationEvents.type, "tool_result"),
        ),
      )
      .orderBy(asc(juniorConversationEvents.seq))
  ).find((candidate) => eventReply(candidate)?.toolCallId === toolCallId);
  if (!row) {
    return;
  }
  const [conversation] = await executor
    .db()
    .select({ location: juniorConversations.location })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, turn.conversationId));
  const location = conversation?.location;
  if (location?.provider !== "slack") {
    return;
  }
  const destination: Destination = {
    platform: "slack",
    teamId: location.teamId,
    channelId: location.channelId,
    ...(location.threadTs ? { threadTs: location.threadTs } : undefined),
  };
  await executor
    .db()
    .insert(juniorTurnOutbox)
    .values({
      id: randomUUID(),
      conversationId: turn.conversationId,
      turnId: turn.turnId,
      eventSeq: row.seq,
      destination,
      destinationKey: exactDestinationKey(destination),
      state: "pending",
    })
    // Untargeted, as `recordReplies`.
    .onConflictDoNothing();
}
