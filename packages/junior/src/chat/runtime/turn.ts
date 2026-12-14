import type { ThreadState } from "@/chat/state/thread";
import type { ThreadTurnFailureCode } from "@/threads/history";

export { buildDeterministicTurnId } from "@/chat/state/turn-id";

export class ThreadTurnBoundaryError extends Error {
  readonly eventId?: string | undefined;
  readonly failureCode: ThreadTurnFailureCode;

  constructor(args: {
    cause: unknown;
    eventId?: string;
    failureCode: ThreadTurnFailureCode;
  }) {
    super(
      args.cause instanceof Error ? args.cause.message : String(args.cause),
      {
        cause: args.cause,
      },
    );
    this.name = "ConversationTurnBoundaryError";
    this.eventId = args.eventId;
    this.failureCode = args.failureCode;
  }
}

export function getThreadTurnBoundaryError(
  error: unknown,
): ThreadTurnBoundaryError | undefined {
  return error instanceof ThreadTurnBoundaryError ? error : undefined;
}

export class CooperativeTurnYieldError extends Error {
  readonly code = "cooperative_turn_yield";

  constructor(message = "Agent turn yielded at a safe boundary") {
    super(message);
    this.name = "CooperativeTurnYieldError";
  }
}

export function isCooperativeTurnYieldError(
  error: unknown,
): error is CooperativeTurnYieldError {
  return error instanceof CooperativeTurnYieldError;
}

export class TurnInputCommitLostError extends Error {
  readonly code = "turn_input_commit_lost";

  constructor(message = "Turn input commit lost its durable owner") {
    super(message);
    this.name = "TurnInputCommitLostError";
  }
}

export function isTurnInputCommitLostError(
  error: unknown,
): error is TurnInputCommitLostError {
  return error instanceof TurnInputCommitLostError;
}

export class TurnInputDeferredError extends Error {
  readonly code = "turn_input_deferred";

  constructor(message = "Turn input is deferred until the active resume ends") {
    super(message);
    this.name = "TurnInputDeferredError";
  }
}

export function isTurnInputDeferredError(
  error: unknown,
): error is TurnInputDeferredError {
  return error instanceof TurnInputDeferredError;
}

export function startActiveTurn(args: {
  conversation: ThreadState;
  nextTurnId: string;
}): void {
  args.conversation.processing.activeTurnId = args.nextTurnId;
}

function clearActiveTurn(conversation: ThreadState, sessionId?: string): void {
  if (!sessionId || conversation.processing.activeTurnId === sessionId) {
    conversation.processing.activeTurnId = undefined;
  }
}

export function markTurnClosed(args: {
  conversation: ThreadState;
  nowMs: number;
  sessionId?: string;
}): void {
  clearActiveTurn(args.conversation, args.sessionId);
  args.conversation.processing.lastCompletedAtMs = args.nowMs;
}

export function markTurnCompleted(args: {
  conversation: ThreadState;
  nowMs: number;
  sessionId: string;
}): void {
  clearActiveTurn(args.conversation, args.sessionId);
  args.conversation.processing.lastCompletedAtMs = args.nowMs;
}

export function markTurnFailed(args: {
  conversation: ThreadState;
  nowMs: number;
  sessionId?: string;
  userMessageId?: string | undefined;
  markConversationMessage: (
    conversation: ThreadState,
    messageId: string | undefined,
    patch: { replied?: boolean; skippedReason?: string },
  ) => void;
}): void {
  clearActiveTurn(args.conversation, args.sessionId);
  args.conversation.processing.lastCompletedAtMs = args.nowMs;
  args.markConversationMessage(args.conversation, args.userMessageId, {
    replied: false,
    skippedReason: "reply failed",
  });
}
