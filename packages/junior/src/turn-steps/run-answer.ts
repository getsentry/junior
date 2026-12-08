// The answer of an Automation run's Turn, as main's worker handles it at the
// Turn's end: `reply` posts to each answer Destination, and an Event Turn's
// `reportBlocked` blocks the Automation.
import type { AppContext } from "@/app/context-types";
import {
  exactDestinationKey,
  type Destination,
} from "@sentry/junior-plugin-api";
import { and, asc, eq } from "drizzle-orm";
import { blockRunAutomation } from "@/automations/block-run";
import { readTurnAnswer } from "@/chat/turn-answer";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { piMessageFromHistoryItem } from "@/core/history/items";
import { agentHistoryFromRow } from "@/core/history/rows";
import { findTurnInputs, findTurnSource } from "@/core/turn/inbox";
import { addOutboxRows } from "@/core/turn/outbox";
import { findTurn } from "@/core/turn/state";
import { juniorConversationEvents, juniorConversations } from "@/db/schema";
import {
  answerDestinationsSchema,
  type TurnInputPayload,
} from "./input-payload";
import { readTurnConversation } from "./turn-behavior";
import { inputSource } from "./input-source";

type EventRow = typeof juniorConversationEvents.$inferSelect;

type AnswerRow = Pick<EventRow, "type" | "schemaVersion" | "payload">;

type AnswerDestination = NonNullable<
  TurnInputPayload["answerDestinations"]
>[number];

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
 * The completed Turn of a gated Conversation, whose answer `recordRunAnswer`
 * handles, or undefined for any other Turn.
 */
export async function findRunAnswerTurn(
  engineCtx: Pick<EngineContext, "executor">,
  turnId: string,
) {
  const [turn, storedSource] = await Promise.all([
    findTurn(engineCtx, turnId),
    findTurnSource(engineCtx, turnId),
  ]);
  const source = storedSource && inputSource(storedSource);
  if (turn?.state !== "completed" || !source) {
    return undefined;
  }
  const { behavior } = await readTurnConversation(engineCtx, turn, { source });
  return behavior.gated ? { turn, source, behavior } : undefined;
}

/**
 * Handles the answer of a completed Turn on a gated Conversation. A `reply`
 * gets an outbox row for each answer Destination that ingress recorded, so a
 * detached Conversation skips an Event's reply as it skips any Event reply.
 * A rerun adds no second row, and the Automation stores its block once.
 */
export async function recordRunAnswer(
  app: Pick<AppContext, "config" | "plugins" | "sql">,
  engineCtx: Pick<EngineContext, "executor">,
  message: { conversationId: string; turnId: string },
): Promise<void> {
  const { executor } = engineCtx;
  const run = await findRunAnswerTurn(engineCtx, message.turnId);
  if (!run) {
    return;
  }
  const { turn, source, behavior } = run;
  const answer = readTurnAnswer(
    await loadTurnAgentHistory(engineCtx, turn.turnId),
  );
  if (answer && "blocked" in answer) {
    // A dispatch run's block is its dispatch outcome, as main's.
    if (
      source.kind === "event" &&
      behavior.tools.reportBlocked === "automation"
    ) {
      await blockRunAutomation(app, turn.conversationId, answer.blocked);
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
  const destinations = await runReplyDestinations(engineCtx, turn, source);
  await addOutboxRows(
    engineCtx,
    turn,
    destinations.map(({ destination, key }) => ({
      eventSeq: row.seq,
      destination,
      destinationKey: key,
    })),
  );
}

/** The places that a gated Turn's `reply` goes, in answer order. */
export async function runReplyDestinations(
  engineCtx: Pick<EngineContext, "executor">,
  turn: { conversationId: string; turnId: string },
  source: { kind: string },
): Promise<AnswerDestination[]> {
  return (
    (await answerDestinations(engineCtx, turn.turnId)) ??
    (source.kind === "event"
      ? await locationDestinations(engineCtx, turn.conversationId)
      : [])
  );
}

/**
 * The places that the Turn's `reply` goes, in order, as ingress recorded them
 * on its first input. Undefined for an input from before ingress recorded
 * them.
 */
export async function answerDestinations(
  engineCtx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<AnswerDestination[] | undefined> {
  const [input] = await findTurnInputs(engineCtx, turnId);
  return answerDestinationsSchema.parse(input?.payload["answerDestinations"]);
}

// An Event input from before ingress recorded answer Destinations posts to
// the Location that the Conversation has now, as the release before did.
async function locationDestinations(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<AnswerDestination[]> {
  const [conversation] = await executor
    .db()
    .select({ location: juniorConversations.location })
    .from(juniorConversations)
    .where(eq(juniorConversations.conversationId, conversationId));
  const location = conversation?.location;
  if (location?.provider !== "slack") {
    return [];
  }
  const destination: Destination = {
    platform: "slack",
    teamId: location.teamId,
    channelId: location.channelId,
    ...(location.threadTs ? { threadTs: location.threadTs } : undefined),
  };
  return [{ destination, key: exactDestinationKey(destination) }];
}
