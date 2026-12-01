// A dispatch's record at the end of its Turn on core, as main's dispatch
// worker projects it: the run's answer settles the dispatch, and its reply's
// provider message id is the dispatch's result message.
import {
  getDispatchIdForConversation,
  getDispatchInputMessageId,
  markDispatchBlocked,
  markDispatchCompleted,
  markDispatchFailed,
  markDispatchResultMessage,
} from "@/chat/agent-dispatch/store";
import { readTurnAnswer } from "@/chat/turn-answer";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { findInputTurn, findTurnSource } from "@/core/turn/inbox";
import { findTurn } from "@/core/turn/state";
import { readTurnConversation } from "./turn-behavior";

type TurnRef = { conversationId: string; turnId: string };

// The dispatch whose Turn this is. A later Turn of the dispatch Conversation,
// such as a Watch Event Turn, has no dispatch: its block goes through
// `recordRunAnswer`.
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

/**
 * Settles a dispatch Turn's dispatch as main does: a failed Turn, or a gated
 * Turn with no answer, fails it; `reportBlocked` blocks it, which blocks an
 * Event automation and tells its creator; any other completed Turn completes
 * it. A cancelled Turn leaves it for the heartbeat to fail. A settled
 * dispatch keeps its outcome, so a rerun changes nothing.
 */
export async function settleDispatchTurn(
  engineCtx: Pick<EngineContext, "executor">,
  message: TurnRef,
): Promise<void> {
  const dispatchId = await turnDispatchId(engineCtx, message);
  if (!dispatchId) {
    return;
  }
  const [turn, source] = await Promise.all([
    findTurn(engineCtx, message.turnId),
    findTurnSource(engineCtx, message.turnId),
  ]);
  if (turn?.state === "failed") {
    await markDispatchFailed(dispatchId, "Agent turn failed");
    return;
  }
  if (turn?.state !== "completed") {
    return;
  }
  const { behavior } = await readTurnConversation(engineCtx, turn, { source });
  if (!behavior.gated) {
    await markDispatchCompleted(dispatchId);
    return;
  }
  const answer = readTurnAnswer(
    await loadTurnAgentHistory(engineCtx, turn.turnId),
  );
  if (!answer) {
    await markDispatchFailed(
      dispatchId,
      "Automation run ended without an answer.",
    );
  } else if ("blocked" in answer) {
    await markDispatchBlocked(dispatchId, answer.blocked.missing);
  } else {
    await markDispatchCompleted(dispatchId);
  }
}

/**
 * Stores a sent reply of a dispatch Turn as its dispatch's result message.
 * Replies of the Conversation's later Turns are not the dispatch's.
 */
export async function recordDispatchResultMessage(
  engineCtx: Pick<EngineContext, "executor">,
  message: TurnRef & { providerMessageId: string },
): Promise<void> {
  const dispatchId = await turnDispatchId(engineCtx, message);
  if (dispatchId) {
    await markDispatchResultMessage(dispatchId, message.providerMessageId);
  }
}
