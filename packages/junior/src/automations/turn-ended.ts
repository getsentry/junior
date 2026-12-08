// What follows an Automation run's Turn on the core Turn engine: its
// dispatch's outcome. The Turn-ended consumer sends a run's answer first
// (turn-steps/turn-ended.ts), so this reads the Turn-settled messages in its
// own consumer group, apart from the host's Turn-end steps.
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
import type { QueueConsumer } from "@/queue/contract";
import { readTurnAnswer } from "@/chat/turn-answer";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { findInputTurn } from "@/core/turn/inbox";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { compat__hasWrittenTurnEnd } from "@/delivery/compat__turn-ended";
import type { HostEngineContext } from "@/turn-steps/engine-context";
import {
  retryWhileRepliesPending,
  settledTurnReplies,
  type SettledTurnReply,
  TurnRepliesPendingError,
} from "@/delivery/turn-replies";
import {
  answerDestinations,
  findRunAnswerTurn,
  runReplyDestinations,
} from "@/turn-steps/run-answer";
import { readTurnSettledMessages } from "@/turn-steps/turn-settled";

type TurnRef = { conversationId: string; turnId: string };
type SettleApp = Pick<AppContext, "config" | "plugins" | "sql" | "state">;
type RunAnswerTurn = NonNullable<Awaited<ReturnType<typeof findRunAnswerTurn>>>;

/**
 * The queue consumer of the Turn-settled messages for Automation runs. It
 * settles the Turn's dispatch once its replies are sent. A settled dispatch
 * keeps its outcome, so a redelivery changes nothing.
 */
export function automationTurnEndedConsumer(
  app: SettleApp,
  engineCtx: HostEngineContext,
): QueueConsumer {
  return retryWhileRepliesPending(
    readTurnSettledMessages(engineCtx, async (message) => {
      const run = await findRunAnswerTurn(engineCtx, message.turnId);
      await settleDispatchTurn(app, engineCtx, message, run);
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
  run: RunAnswerTurn | undefined,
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
  // The Turn-settled message follows main's end, which follows the run's
  // answer rows, so this retries only if the end is missing.
  if (!(await compat__hasWrittenTurnEnd(engineCtx, turn))) {
    throw new TurnRepliesPendingError(turn.turnId);
  }
  const replies = await settledTurnReplies(engineCtx, turn.turnId);
  const resultMessageTs = await findResultMessage(
    engineCtx,
    turn.turnId,
    replies,
  );
  if (!run) {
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
  } else if (
    "reply" in answer &&
    (await replyNotRecorded(engineCtx, run, replies))
  ) {
    await markDispatchFailed(app, dispatchId, RUN_REPLY_NOT_RECORDED_ERROR);
  } else {
    await markDispatchCompleted(app, dispatchId, resultMessageTs);
  }
}

// The error of a run whose `reply` has a Destination but no outbox row: the
// Turn-ended work's last try failed before it recorded the rows.
const RUN_REPLY_NOT_RECORDED_ERROR = "Automation run's reply was not posted.";

async function replyNotRecorded(
  engineCtx: Pick<EngineContext, "executor">,
  { turn, source }: RunAnswerTurn,
  replies: readonly SettledTurnReply[],
): Promise<boolean> {
  const keys = (await runReplyDestinations(engineCtx, turn, source)).map(
    (place) => place.key,
  );
  return (
    keys.length > 0 &&
    !replies.some((reply) => keys.includes(reply.destinationKey))
  );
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
