/**
 * End a cancelled Turn: a stop that a worker saw, or a stop of a Turn that
 * waits for sign-in with no worker.
 */
import type { AppContext } from "@/app/context-types";
import { deleteWebAuthorization } from "@/chat/conversations/web-authorization";
import {
  hydrateConversationMessages,
  persistConversationMessages,
} from "@/chat/conversations/messages";
import { createTurnLifecycle } from "@/chat/conversations/turn-lifecycle";

import {
  getPersistedThreadState,
  persistThreadRuntimeState,
} from "@/chat/runtime/thread-state";
import { markTurnClosed } from "@/chat/runtime/turn";
import { getTurnUserMessage } from "@/chat/runtime/turn-user-message";
import { markConversationMessage } from "@/chat/services/conversation-memory";
import { clearPendingAuth } from "@/chat/services/pending-auth";
import {
  coerceThreadConversationState,
  type ThreadConversationState,
} from "@/chat/state/conversation";
import { abandonTurnRecord } from "@/chat/task-execution/checkpoint";
import { getAuthPausedConversationTurnId } from "@/chat/task-execution/mailbox-turn";
import type { SandboxRef } from "@/chat/sandbox/ref";
import type { StateAdapter } from "chat";

/** Close a cancelled Turn, save it, and acknowledge its input. */
export async function completeCancelledConversationTurn(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    acknowledge(): Promise<void>;
    conversation: ThreadConversationState;
    conversationId: string;
    sandboxRef?: SandboxRef | undefined;
    /** The state that holds the web sign-in request, if not the app's. */
    state?: StateAdapter | undefined;
    turnId: string;
    userMessageId: string | undefined;
  },
): Promise<void> {
  // The stop's state holds the thread state and the web sign-in request.
  const stateApp = { state: args.state ?? app.state, stores: app.stores };
  const pendingAuthorization =
    args.conversation.processing.pendingAuth?.sessionId === args.turnId
      ? args.conversation.processing.pendingAuth
      : undefined;
  await abandonTurnRecord(app, {
    conversationId: args.conversationId,
    turnId: args.turnId,
    errorMessage: "Turn cancelled",
  });
  clearPendingAuth(args.conversation, args.turnId);
  markConversationMessage(args.conversation, args.userMessageId, {
    replied: false,
    skippedReason: "turn cancelled",
  });
  markTurnClosed({
    conversation: args.conversation,
    nowMs: Date.now(),
    sessionId: args.turnId,
  });
  if (pendingAuthorization) {
    await deleteWebAuthorization(stateApp, {
      actorId: pendingAuthorization.actorId,
      conversationId: args.conversationId,
    });
  }
  // The transcript and its title use the app. The thread state goes to the
  // stop's state.
  await persistConversationMessages(app, {
    conversation: args.conversation,
    conversationId: args.conversationId,
  });
  await persistThreadRuntimeState(stateApp, args.conversationId, {
    conversation: args.conversation,
    sandboxRef: args.sandboxRef,
  });
  await createTurnLifecycle(app).complete({
    conversationId: args.conversationId,
    createdAtMs: Date.now(),
    outcome: "cancelled",
    turnId: args.turnId,
  });
  await args.acknowledge();
}

/**
 * End the Turn of a stopped Conversation that waits for sign-in, so a later
 * sign-in cannot resume it. A web Turn waits as an auth-paused Turn record. A
 * Slack request waits as the thread's pending sign-in. Every stop path calls
 * this, because no worker holds a waiting Turn and the stop wake can go to
 * queued input first. `state` is the stop's state, when it is not the app's.
 */
export async function cancelSignInWait(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  conversationId: string,
  state?: StateAdapter,
): Promise<void> {
  const turnId =
    (await getAuthPausedConversationTurnId(app, conversationId)) ??
    coerceThreadConversationState(
      await getPersistedThreadState(
        { state: state ?? app.state },
        conversationId,
      ),
    ).processing.pendingAuth?.sessionId;
  if (turnId) {
    await cancelSignInPausedTurn(app, { conversationId, state, turnId });
  }
}

/**
 * Cancel a Turn that waits for sign-in outside its worker, with the same
 * cleanup as a stopped resume.
 */
export async function cancelSignInPausedTurn(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    conversationId: string;
    state?: StateAdapter | undefined;
    turnId: string;
  },
): Promise<void> {
  // Claim the Turn first. If a worker resumed it, the worker owns its end.
  const claimed = await abandonTurnRecord(app, {
    conversationId: args.conversationId,
    errorMessage: "Turn cancelled",
    onlyIfAuthPaused: true,
    turnId: args.turnId,
  });
  if (!claimed) return;
  const conversation = coerceThreadConversationState(
    await getPersistedThreadState(
      { state: args.state ?? app.state },
      args.conversationId,
    ),
  );
  await hydrateConversationMessages(app, {
    conversation,
    conversationId: args.conversationId,
  });
  await completeCancelledConversationTurn(app, {
    // No worker holds this Turn's input.
    acknowledge: async () => {},
    conversation,
    conversationId: args.conversationId,
    state: args.state,
    turnId: args.turnId,
    // A stranded Turn can lack its Message; the stop still ends the Turn.
    userMessageId: getTurnUserMessage(conversation, args.turnId)?.id,
  });
}
