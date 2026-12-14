/** End a mailbox Turn that failed on its final attempt. */
import type { AppContext } from "@/app/context-types";
import type { Actor } from "@sentry/junior-plugin-api";
import type { ThreadTurnFailureCode } from "@/threads/history";
import type { ThreadTurnLifecycle } from "@/threads/turn-lifecycle";
import { logException } from "@/chat/logging";
import { persistThreadStateById } from "@/chat/runtime/thread-state";
import { markTurnFailed } from "@/chat/runtime/turn";
import type { SandboxRef } from "@/chat/sandbox/ref";
import { markThreadMessage } from "@/chat/services/thread-memory";
import type { ThreadState } from "@/chat/state/thread";
import {
  failTurnRecord,
  getTurnRecord,
} from "@/chat/task-execution/checkpoint";

function captureThreadTurnFailure(args: {
  conversationId: string;
  error: unknown;
  failureCode: ThreadTurnFailureCode;
  runId?: string | undefined;
  turnId: string;
}): string | undefined {
  const eventId = logException(
    args.error,
    `conversation.turn.${args.failureCode}`,
    {
      conversationId: args.conversationId,
      ...(args.runId ? { runId: args.runId } : undefined),
      turnId: args.turnId,
    },
  );
  return typeof eventId === "string" ? eventId : undefined;
}

/**
 * Record a final-attempt failure on the Turn record, the Conversation, and
 * the Turn lifecycle, so the Turn ends failed and its update reaches the
 * starter and Watches. The caller still acknowledges the input.
 */
export async function failThreadTurn(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "plugins"
    | "sql"
    | "state"
    | "stores"
    | "gatewayProviderCopies"
  >,
  args: {
    conversation: ThreadState;
    conversationId: string;
    failure: unknown;
    failureCode: ThreadTurnFailureCode;
    lifecycle: ThreadTurnLifecycle;
    modelFailureCaptureAttempted: boolean;
    modelFailureEventId: string | undefined;
    reportAs: Actor;
    runId: string | undefined;
    /** The Sandbox that the Turn started with. */
    sandboxRef: SandboxRef | undefined;
    turnId: string;
    userMessageId: string;
  },
): Promise<void> {
  const {
    conversation,
    conversationId,
    failure,
    failureCode,
    runId,
    turnId,
    userMessageId,
  } = args;
  const failureEventId =
    args.modelFailureCaptureAttempted && failureCode === "agent_run_failed"
      ? args.modelFailureEventId
      : captureThreadTurnFailure({
          conversationId,
          error: failure,
          failureCode,
          runId,
          turnId,
        });
  // Fail the Turn record too, or a later wake with no new input
  // resumes this Turn as the open mailbox Turn (JUNIOR-9M). Its own
  // try so a lock timeout here still fails the Conversation copy.
  try {
    const latest = await getTurnRecord(app, conversationId, turnId);
    if (latest) {
      await failTurnRecord(app, {
        conversationId,
        errorMessage:
          failure instanceof Error ? failure.message : String(failure),
        expectedVersion: latest.version,
        turnId,
      });
    }
  } catch (turnRecordError) {
    captureThreadTurnFailure({
      conversationId,
      error: turnRecordError,
      failureCode: "persistence_failed",
      runId,
      turnId,
    });
  }
  try {
    markTurnFailed({
      conversation,
      nowMs: Date.now(),
      sessionId: turnId,
      userMessageId,
      markConversationMessage: markThreadMessage,
    });
    await persistThreadStateById(app, conversationId, {
      conversation,
      sandboxRef: args.sandboxRef ?? null,
    });
  } catch (persistenceError) {
    captureThreadTurnFailure({
      conversationId,
      error: persistenceError,
      failureCode: "persistence_failed",
      runId,
      turnId,
    });
  }
  await args.lifecycle.fail({
    conversationId,
    createdAtMs: Date.now(),
    ...(failureEventId ? { eventId: failureEventId } : undefined),
    failureCode,
    failureText: failure instanceof Error ? failure.message : String(failure),
    reportAs: args.reportAs,
    turnId,
  });
}
