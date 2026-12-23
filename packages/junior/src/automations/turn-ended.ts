import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SlackWorkspaceContext } from "@/chat/slack-workspace";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import {
  getDispatchIdForThread,
  getDispatchInputMessageId,
  getDispatchRecord,
  isTerminalDispatchStatus,
  markDispatchSettled,
} from "@/chat/agent-dispatch/store";
import type { QueueConsumer } from "@/queue/contract";
import { readTurnAnswer } from "@/chat/turn-answer";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { findInputTurn } from "@/core/turn/inbox";
import { loadTurnStepFacts } from "@/core/turn/step-facts";
import { findTurn, type TurnRecord } from "@/core/turn/state";
import { hasTurnEnded } from "@/threads/turn-lifecycle";
import type { HostEngineContext } from "@/turn-steps/engine-context";
import {
  retryWhileRepliesPending,
  settledTurnReplies,
  type SettledTurnReply,
  TurnRepliesPendingError,
} from "@/delivery/turn-replies";
import { recordRunBlock } from "@/automations/block-run";
import {
  blockDispatchedAutomation,
  recordDispatchOutcome,
} from "@/automations/dispatch-outcome";
import type { DispatchRecord } from "@/chat/agent-dispatch/types";
import { answerDestinations, findRunAnswerTurn } from "@/turn-steps/run-answer";
import { readTurnSettledMessages } from "@/turn-steps/turn-settled";

type TurnRef = { threadId: string; turnId: string };
type SettleApp = Pick<BaseContext, "config" | "sql" | "state"> &
  Pick<PluginsContext, "plugins"> &
  SlackWorkspaceContext &
  CoreHooksContext;

export function automationTurnEndedConsumer(
  app: SettleApp,
  engineCtx: HostEngineContext,
): QueueConsumer {
  return retryWhileRepliesPending(
    readTurnSettledMessages(engineCtx, async (message) => {
      await recordRunBlock(app, engineCtx, message);
      const answersRun = Boolean(
        await findRunAnswerTurn(engineCtx, message.turnId),
      );
      await settleDispatchTurn(app, engineCtx, message, answersRun);
    }),
  );
}

async function turnDispatchId(
  engineCtx: Pick<EngineContext, "executor">,
  { threadId, turnId }: TurnRef,
): Promise<string | undefined> {
  const dispatchId = getDispatchIdForThread(threadId);
  if (!dispatchId) {
    return undefined;
  }
  const turn = await findInputTurn(engineCtx, {
    threadId,
    idempotencyKey: getDispatchInputMessageId(dispatchId),
  });
  return turn?.turnId === turnId ? dispatchId : undefined;
}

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
  const outcome = await readDispatchOutcome(engineCtx, message, answersRun);
  if (outcome) await settleDispatch(app, dispatch, outcome);
}

type DispatchOutcome =
  | { status: "completed"; resultMessageTs: string | undefined }
  | {
      status: "blocked" | "failed";
      errorMessage: string;
      resultMessageTs?: string | undefined;
    };

async function readDispatchOutcome(
  engineCtx: Pick<EngineContext, "executor">,
  message: TurnRef,
  answersRun: boolean,
): Promise<DispatchOutcome | undefined> {
  const turn = await findTurn(engineCtx, message.turnId);
  if (turn?.state === "failed") {
    return {
      status: "failed",
      errorMessage: await runFailureMessage(engineCtx, turn),
    };
  }
  if (turn?.state !== "completed") return undefined;
  if (!(await hasTurnEnded(engineCtx, turn))) {
    throw new TurnRepliesPendingError(turn.turnId);
  }
  const replies = await settledTurnReplies(engineCtx, turn.turnId);
  const resultMessageTs = await findResultMessage(
    engineCtx,
    turn.turnId,
    replies,
  );
  if (!answersRun) return { status: "completed", resultMessageTs };
  const answer = readTurnAnswer(
    await loadTurnAgentHistory(engineCtx, turn.turnId),
  );
  if (!answer) {
    return {
      status: "failed",
      errorMessage: "Automation run ended without an answer.",
      resultMessageTs,
    };
  }
  if ("blocked" in answer) {
    return {
      status: "blocked",
      errorMessage: answer.blocked.missing,
      resultMessageTs,
    };
  }
  const refusedError = replies.find((reply) => reply.error)?.error;
  return refusedError
    ? { status: "failed", errorMessage: refusedError }
    : { status: "completed", resultMessageTs };
}

async function settleDispatch(
  app: SettleApp,
  dispatch: DispatchRecord,
  outcome: DispatchOutcome,
): Promise<void> {
  if (outcome.status === "blocked") {
    await blockDispatchedAutomation(app, dispatch, outcome.errorMessage);
  }
  const settled = await markDispatchSettled(app, dispatch.id, outcome);
  if (settled) await recordDispatchOutcome(app, settled, outcome.status);
}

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
