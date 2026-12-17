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
  threadId: string;
  error: unknown;
  failureCode: ThreadTurnFailureCode;
  runId?: string | undefined;
  turnId: string;
}): string | undefined {
  const eventId = logException(
    args.error,
    `conversation.turn.${args.failureCode}`,
    {
      threadId: args.threadId,
      ...(args.runId ? { runId: args.runId } : undefined),
      turnId: args.turnId,
    },
  );
  return typeof eventId === "string" ? eventId : undefined;
}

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
    threadId: string;
    failure: unknown;
    failureCode: ThreadTurnFailureCode;
    lifecycle: ThreadTurnLifecycle;
    modelFailureCaptureAttempted: boolean;
    modelFailureEventId: string | undefined;
    reportAs: Actor;
    runId: string | undefined;
    sandboxRef: SandboxRef | undefined;
    turnId: string;
    userMessageId: string;
  },
): Promise<void> {
  const {
    conversation,
    threadId,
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
          threadId,
          error: failure,
          failureCode,
          runId,
          turnId,
        });
  try {
    const latest = await getTurnRecord(app, threadId, turnId);
    if (latest) {
      await failTurnRecord(app, {
        threadId,
        errorMessage:
          failure instanceof Error ? failure.message : String(failure),
        expectedVersion: latest.version,
        turnId,
      });
    }
  } catch (turnRecordError) {
    captureThreadTurnFailure({
      threadId,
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
    await persistThreadStateById(app, threadId, {
      conversation,
      sandboxRef: args.sandboxRef ?? null,
    });
  } catch (persistenceError) {
    captureThreadTurnFailure({
      threadId,
      error: persistenceError,
      failureCode: "persistence_failed",
      runId,
      turnId,
    });
  }
  await args.lifecycle.fail({
    threadId,
    createdAtMs: Date.now(),
    ...(failureEventId ? { eventId: failureEventId } : undefined),
    failureCode,
    failureText: failure instanceof Error ? failure.message : String(failure),
    reportAs: args.reportAs,
    turnId,
  });
}
