// What follows an Automation run's Turn on the core Turn engine: its answer's
// outbox rows, and its dispatch's outcome. It reads the Turn-ended messages
// in its own consumer group, apart from the host's Turn-end steps.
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
import type { ConversationWorkQueue } from "@/chat/task-execution/queue";
import { readTurnAnswer } from "@/chat/turn-answer";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { readTurnEndedMessages } from "@/core/turn/ended";
import { findInputTurn } from "@/core/turn/inbox";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { compat__writeTurnEnded } from "@/delivery/compat__turn-ended";
import { deliverConversation, type Delivery } from "@/delivery/deliver";
import type { HostEngineContext } from "@/turn-steps/engine-context";
import {
  retryWhileRepliesPending,
  settledTurnReplies,
  type SettledTurnReply,
} from "@/delivery/turn-replies";
import {
  answerDestinations,
  findRunAnswerTurn,
  recordRunAnswer,
} from "@/turn-steps/run-answer";

type TurnRef = { conversationId: string; turnId: string };
type SettleApp = Pick<
  AppContext,
  "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
>;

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
  compat__mainWorkQueue: ConversationWorkQueue,
): QueueConsumer {
  const botName = app.config.bot.userName;
  return retryWhileRepliesPending(
    readTurnEndedMessages(engineCtx, async (message) => {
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
          compat__mainWorkQueue,
        );
        // Compat: main's end event comes after the run's answer.
        await compat__writeTurnEnded(engineCtx, message, botName, "skip");
      }
      await settleDispatchTurn(app, engineCtx, message, answersRun);
    }),
  );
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
    await markDispatchFailed(
      app,
      dispatchId,
      await runFailureMessage(engineCtx, turn),
    );
    return;
  }
  if (turn?.state !== "completed") {
    return;
  }
  const replies = await settledTurnReplies(engineCtx, turn.turnId);
  const resultMessageTs = await findResultMessage(
    engineCtx,
    turn.turnId,
    replies,
  );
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
    return;
  }
  if ("blocked" in answer) {
    await markDispatchBlocked(
      app,
      dispatchId,
      answer.blocked.missing,
      resultMessageTs,
    );
    return;
  }
  // Main fails a run whose outcome post Slack refused, with Slack's error
  // (chat/providers/slack/turn.ts:896-912, chat/agent-dispatch/work.ts:603).
  const refusedError = replies.find((reply) => reply.error)?.error;
  if (refusedError) {
    await markDispatchFailed(app, dispatchId, refusedError);
  } else {
    await markDispatchCompleted(app, dispatchId, resultMessageTs);
  }
}

// Main's error of a failed run: the failed model reply's error, or else the
// error that ended the Turn (chat/agent-dispatch/work.ts:395-401,603-607).
// A Turn that ran out of tries in a later claim has no error to show.
async function runFailureMessage(
  engineCtx: Pick<EngineContext, "executor">,
  turn: TurnRecord,
): Promise<string> {
  if (turn.failureCode === "model_failed") {
    const facts = await loadTurnStepFacts(engineCtx, turn.turnId);
    const error = facts.find((fact) => fact.kind === "failed_reply_error");
    if (error) {
      return error.text;
    }
  }
  return turn.endReason && turn.endReason !== "attempts_exhausted"
    ? turn.endReason
    : "Agent turn failed";
}

// The provider message id of the Turn's last sent post, in event order and
// then answer order, as main's dispatch stores its reply's last post.
async function findResultMessage(
  engineCtx: Pick<EngineContext, "executor">,
  turnId: string,
  rows: readonly SettledTurnReply[],
): Promise<string | undefined> {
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
