// What follows an Automation run's Turn on the core Turn engine: its answer's
// outbox rows, and its dispatch's outcome. It reads the Turn-ended messages
// in its own consumer group, apart from the host's Turn-end steps.
import { asc, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import {
  getDispatchIdForConversation,
  getDispatchInputMessageId,
  getDispatchRecord,
  isTerminalDispatchStatus,
  markDispatchBlocked,
  markDispatchCompleted,
  markDispatchFailed,
} from "@/chat/agent-dispatch/store";
import type { QueueConsumer } from "@/chat/queue/provider";
import { readTurnAnswer } from "@/chat/turn-answer";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { findInputTurn } from "@/core/turn/inbox";
import { findTurn } from "@/core/turn/state";
import { juniorTurnOutbox } from "@/db/schema";
import { compat__writeTurnEnded } from "@/delivery/compat__turn-ended";
import { deliverConversation, type Delivery } from "@/delivery/deliver";
import type { HostEngineContext } from "@/turn-steps/engine-context";
import {
  answerDestinations,
  findRunAnswerTurn,
  recordRunAnswer,
} from "@/turn-steps/run-answer";

type TurnRef = { conversationId: string; turnId: string };
type SettleApp = Pick<AppContext, "config" | "plugins" | "sql" | "state">;

// A dispatch settles after its Turn's replies, as main's settles after the
// reply that Slack accepted. Delivery retries a send within a few minutes.
const REPLIES_PENDING_RETRY_SECONDS = 10;

// The dispatch Turn still has a reply to send, so its outcome waits.
class DispatchRepliesPendingError extends Error {
  constructor(turnId: string) {
    super(`Turn ${turnId} has replies to send`);
    this.name = "DispatchRepliesPendingError";
  }
}

/**
 * The queue consumer of the Turn-ended messages for Automation runs. It adds
 * a run's answer to the outbox and sends it, then settles the Turn's
 * dispatch. It retries by throwing, so a redelivery repeats only what did
 * not happen yet. The app's bot authors the replies in main's events.
 */
export function automationTurnEndedConsumer(
  app: SettleApp,
  engineCtx: HostEngineContext,
  delivery: Delivery,
): QueueConsumer {
  const botName = app.config.bot.userName;
  const consumer = readTurnEndedMessages(engineCtx, async (message) => {
    const answersRun = Boolean(
      await findRunAnswerTurn(engineCtx, message.turnId),
    );
    if (answersRun) {
      await recordRunAnswer(app, engineCtx, message);
      await deliverConversation(
        app,
        engineCtx,
        message.conversationId,
        delivery,
        botName,
      );
      // Compat: main's end event comes after the run's answer.
      await compat__writeTurnEnded(engineCtx, message, botName);
    }
    await settleDispatchTurn(app, engineCtx, message, answersRun);
  });
  return {
    ...consumer,
    retry: (error, metadata) =>
      error instanceof DispatchRepliesPendingError
        ? { afterSeconds: REPLIES_PENDING_RETRY_SECONDS }
        : consumer.retry(error, metadata),
  };
}

// The dispatch whose Turn this is. A later Turn of the dispatch Conversation,
// such as a Watch Event Turn, has none.
async function turnDispatchId(
  engineCtx: Pick<EngineContext, "executor">,
  { conversationId, turnId }: TurnRef,
): Promise<string | undefined> {
  const dispatchId = getDispatchIdForConversation(conversationId);
  if (!dispatchId) {
    return undefined;
  }
  const turn = await findInputTurn(engineCtx, {
    conversationId,
    idempotencyKey: getDispatchInputMessageId(dispatchId),
  });
  return turn?.turnId === turnId ? dispatchId : undefined;
}

// Settles the Turn's dispatch as main's worker does. A cancelled Turn leaves
// it for the heartbeat to fail, as on main. A settled dispatch keeps its
// outcome, so a redelivery changes nothing.
async function settleDispatchTurn(
  app: SettleApp,
  engineCtx: Pick<EngineContext, "executor">,
  message: TurnRef,
  answersRun: boolean,
): Promise<void> {
  const dispatchId = await turnDispatchId(engineCtx, message);
  if (!dispatchId) {
    return;
  }
  const dispatch = await getDispatchRecord(app, dispatchId);
  if (!dispatch || isTerminalDispatchStatus(dispatch.status)) {
    return;
  }
  const turn = await findTurn(engineCtx, message.turnId);
  if (turn?.state === "failed") {
    await markDispatchFailed(app, dispatchId, "Agent turn failed");
    return;
  }
  if (turn?.state !== "completed") {
    return;
  }
  const resultMessageTs = await findResultMessage(engineCtx, turn.turnId);
  if (!answersRun) {
    await markDispatchCompleted(app, dispatchId, resultMessageTs);
    return;
  }
  const answer = readTurnAnswer(
    await loadTurnAgentHistory(engineCtx, turn.turnId),
  );
  if (!answer) {
    await markDispatchFailed(
      app,
      dispatchId,
      "Automation run ended without an answer.",
      resultMessageTs,
    );
  } else if ("blocked" in answer) {
    await markDispatchBlocked(
      app,
      dispatchId,
      answer.blocked.missing,
      resultMessageTs,
    );
  } else {
    await markDispatchCompleted(app, dispatchId, resultMessageTs);
  }
}

// The provider message id of the Turn's last sent post, in event order and
// then answer order, as main's dispatch stores its reply's last post. Throws
// while a row of the Turn waits to send.
async function findResultMessage(
  engineCtx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<string | undefined> {
  const rows = await engineCtx.executor
    .db()
    .select({
      destinationKey: juniorTurnOutbox.destinationKey,
      eventSeq: juniorTurnOutbox.eventSeq,
      providerMessageId: juniorTurnOutbox.providerMessageId,
      state: juniorTurnOutbox.state,
    })
    .from(juniorTurnOutbox)
    .where(eq(juniorTurnOutbox.turnId, turnId))
    .orderBy(asc(juniorTurnOutbox.eventSeq));
  if (rows.some((row) => row.state === "pending")) {
    throw new DispatchRepliesPendingError(turnId);
  }
  const order = (await answerDestinations(engineCtx, turnId))?.map(
    (place) => place.key,
  );
  const rank = (key: string) => order?.indexOf(key) ?? 0;
  let last: (typeof rows)[number] | undefined;
  for (const row of rows) {
    if (
      row.providerMessageId &&
      (!last ||
        row.eventSeq > last.eventSeq ||
        rank(row.destinationKey) >= rank(last.destinationKey))
    ) {
      last = row;
    }
  }
  return last?.providerMessageId ?? undefined;
}
