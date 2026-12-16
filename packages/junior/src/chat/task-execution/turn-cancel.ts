import type { AppContext } from "@/app/context-types";
import { deleteWebAuthorization } from "@/threads/web-authorization";
import {
  hydrateThreadMessages,
  persistThreadMessages,
} from "@/threads/messages";
import { createTurnLifecycle } from "@/threads/turn-lifecycle";

import {
  getPersistedThreadState,
  persistThreadRuntimeState,
} from "@/chat/runtime/thread-state";
import { markTurnClosed } from "@/chat/runtime/turn";
import { getTurnUserMessage } from "@/chat/runtime/turn-user-message";
import { markThreadMessage } from "@/chat/services/thread-memory";
import { clearPendingAuth } from "@/chat/services/pending-auth";
import { coerceThreadState, type ThreadState } from "@/chat/state/thread";
import { abandonTurnRecord } from "@/chat/task-execution/checkpoint";
import { getAuthPausedThreadTurnId } from "@/chat/task-execution/mailbox-turn";
import type { SandboxRef } from "@/chat/sandbox/ref";
import type { StateAdapter } from "chat";

export async function completeCancelledThreadTurn(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  args: {
    acknowledge(): Promise<void>;
    conversation: ThreadState;
    conversationId: string;
    sandboxRef?: SandboxRef | undefined;
    state?: StateAdapter | undefined;
    turnId: string;
    userMessageId: string | undefined;
  },
): Promise<void> {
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
  markThreadMessage(args.conversation, args.userMessageId, {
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
  await persistThreadMessages(app, {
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

export async function cancelSignInWait(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  threadId: string,
  state?: StateAdapter,
): Promise<void> {
  const turnId =
    (await getAuthPausedThreadTurnId(app, threadId)) ??
    coerceThreadState(
      await getPersistedThreadState({ state: state ?? app.state }, threadId),
    ).processing.pendingAuth?.sessionId;
  if (turnId) {
    await cancelSignInPausedTurn(app, {
      conversationId: threadId,
      state,
      turnId,
    });
  }
}

export async function cancelSignInPausedTurn(
  app: Pick<
    AppContext,
    | "attachmentStorage"
    | "catalog"
    | "config"
    | "conversationTitles"
    | "gatewayProviderCopies"
    | "plugins"
    | "queue"
    | "slackAdapter"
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
  const claimed = await abandonTurnRecord(app, {
    conversationId: args.conversationId,
    errorMessage: "Turn cancelled",
    onlyIfAuthPaused: true,
    turnId: args.turnId,
  });
  if (!claimed) return;
  const thread = coerceThreadState(
    await getPersistedThreadState(
      { state: args.state ?? app.state },
      args.conversationId,
    ),
  );
  await hydrateThreadMessages(app, {
    conversation: thread,
    conversationId: args.conversationId,
  });
  await completeCancelledThreadTurn(app, {
    acknowledge: async () => {},
    conversation: thread,
    conversationId: args.conversationId,
    state: args.state,
    turnId: args.turnId,
    userMessageId: getTurnUserMessage(thread, args.turnId)?.id,
  });
}
