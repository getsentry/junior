import type { AppContext } from "@/app/context-types";
import {
  getPersistedThreadState,
  persistThreadStateById,
} from "@/chat/runtime/thread-state";
import { markTurnClosed } from "@/chat/runtime/turn";
import { getTurnUserMessageId } from "@/chat/runtime/turn-user-message";
import { markThreadMessage } from "@/chat/services/thread-memory";
import { coerceThreadState, type ThreadState } from "@/chat/state/thread";
import { hydrateThreadMessages } from "@/threads/messages";

/** Mark an auth-paused turn complete after private authorization link delivery. */
export function completeAuthPauseTurn(args: {
  conversation: ThreadState;
  sessionId: string;
}): void {
  markThreadMessage(
    args.conversation,
    getTurnUserMessageId(args.conversation, args.sessionId),
    {
      replied: true,
      skippedReason: undefined,
    },
  );
  markTurnClosed({
    conversation: args.conversation,
    nowMs: Date.now(),
    sessionId: args.sessionId,
  });
}

/** Reload thread state, mark the auth pause as parked, and persist it. */
export async function persistAuthPauseTurnState(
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
    sessionId: string;
    threadStateId: string;
  },
): Promise<void> {
  const currentState = await getPersistedThreadState(app, args.threadStateId);
  const thread = coerceThreadState(currentState);
  await hydrateThreadMessages(app, {
    conversation: thread,
    conversationId: args.threadStateId,
  });
  completeAuthPauseTurn({
    conversation: thread,
    sessionId: args.sessionId,
  });
  await persistThreadStateById(app, args.threadStateId, {
    conversation: thread,
  });
}
