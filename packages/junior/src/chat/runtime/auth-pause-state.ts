import type { AppContext } from "@/app/context-types";
import {
  getPersistedConversationState,
  persistConversationState,
} from "@/chat/runtime/conversation-state";
import { markTurnClosed } from "@/chat/runtime/turn";
import { getTurnUserMessageId } from "@/chat/runtime/turn-user-message";
import { markConversationMessage } from "@/chat/services/conversation-memory";
import {
  coerceConversationState,
  type ConversationState,
} from "@/chat/state/conversation";
import { hydrateConversationMessages } from "@/conversations/messages";

/** Mark an auth-paused turn complete after private authorization link delivery. */
export function completeAuthPauseTurn(args: {
  conversation: ConversationState;
  sessionId: string;
}): void {
  markConversationMessage(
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
  const currentState = await getPersistedConversationState(
    app,
    args.threadStateId,
  );
  const conversation = coerceConversationState(currentState);
  await hydrateConversationMessages(app, {
    conversation,
    conversationId: args.threadStateId,
  });
  completeAuthPauseTurn({
    conversation,
    sessionId: args.sessionId,
  });
  await persistConversationState(app, args.threadStateId, { conversation });
}
