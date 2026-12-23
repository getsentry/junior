import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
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
import { juniorThreadEvents, juniorThreads } from "@/db/schema";
import {
  answerDestinationsSchema,
  type TurnInputPayload,
} from "./input-payload";
import { readTurnThread } from "./turn-behavior";
import { inputSource } from "./input-source";

type EventRow = typeof juniorThreadEvents.$inferSelect;

type AnswerRow = Pick<EventRow, "type" | "schemaVersion" | "payload">;

type AnswerDestination = NonNullable<
  TurnInputPayload["answerDestinations"]
>[number];

function eventAnswer(row: AnswerRow) {
  if (row.type !== "tool_result") {
    return undefined;
  }
  const data = agentHistoryFromRow(row);
  return data.type === "tool_result"
    ? readTurnAnswer([piMessageFromHistoryItem(data)])
    : undefined;
}

function eventReply(row: AnswerRow) {
  const answer = eventAnswer(row);
  return answer && "reply" in answer ? answer.reply : undefined;
}

export function noReplyNoteText(row: AnswerRow): string | undefined {
  const answer = eventAnswer(row);
  return answer && "noReply" in answer ? answer.noReply.note : undefined;
}

export function runAnswerReplyText(row: AnswerRow): string | undefined {
  return eventReply(row)?.text ?? noReplyNoteText(row);
}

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
  const { behavior } = await readTurnThread(engineCtx, turn, { source });
  return behavior.gated ? { turn, source, behavior } : undefined;
}

export async function recordRunAnswerRows(
  engineCtx: Pick<EngineContext, "executor">,
  message: { threadId: string; turnId: string },
): Promise<void> {
  const { executor } = engineCtx;
  const run = await findRunAnswerTurn(engineCtx, message.turnId);
  if (!run) {
    return;
  }
  const { turn, source } = run;
  const answer = readTurnAnswer(
    await loadTurnAgentHistory(engineCtx, turn.turnId),
  );
  if (!answer || !("reply" in answer)) {
    return;
  }
  const { toolCallId } = answer.reply;
  const row = (
    await executor
      .db()
      .select()
      .from(juniorThreadEvents)
      .where(
        and(
          eq(juniorThreadEvents.turnId, turn.turnId),
          eq(juniorThreadEvents.type, "tool_result"),
        ),
      )
      .orderBy(asc(juniorThreadEvents.seq))
  ).find((candidate) => eventReply(candidate)?.toolCallId === toolCallId);
  if (!row) {
    return;
  }
  const destinations =
    (await answerDestinations(engineCtx, turn.turnId)) ??
    (source.kind === "event"
      ? await locationDestinations(engineCtx, turn.threadId)
      : []);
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

export async function recordRunBlock(
  app: Pick<BaseContext, "config" | "sql"> & Pick<PluginsContext, "plugins">,
  engineCtx: Pick<EngineContext, "executor">,
  message: { threadId: string; turnId: string },
): Promise<void> {
  const run = await findRunAnswerTurn(engineCtx, message.turnId);
  if (
    run?.source.kind !== "event" ||
    run.behavior.tools.reportBlocked !== "automation"
  ) {
    return;
  }
  const answer = readTurnAnswer(
    await loadTurnAgentHistory(engineCtx, run.turn.turnId),
  );
  if (answer && "blocked" in answer) {
    await blockRunAutomation(app, run.turn.threadId, answer.blocked);
  }
}

export async function answerDestinations(
  engineCtx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<AnswerDestination[] | undefined> {
  const [input] = await findTurnInputs(engineCtx, turnId);
  return answerDestinationsSchema.parse(input?.payload["answerDestinations"]);
}

async function locationDestinations(
  { executor }: Pick<EngineContext, "executor">,
  threadId: string,
): Promise<AnswerDestination[]> {
  const [conversation] = await executor
    .db()
    .select({ location: juniorThreads.location })
    .from(juniorThreads)
    .where(eq(juniorThreads.threadId, threadId));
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
