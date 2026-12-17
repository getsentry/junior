import type { AppContext } from "@/app/context-types";
import { createTurnLifecycle } from "@/threads/turn-lifecycle";
import { deleteWebAuthorization } from "@/threads/web-authorization";

import { hydrateThreadMessages } from "@/threads/messages";
import {
  getPersistedThreadState,
  persistThreadStateById,
} from "@/chat/runtime/thread-state";
import { markTurnClosed } from "@/chat/runtime/turn";
import { coerceThreadState, type ThreadState } from "@/chat/state/thread";
import { canJoinTurn } from "@/chat/task-execution/attempt-selection";
import {
  abandonTurnRecord,
  getTurnRecord,
  type TurnRecord,
} from "@/chat/task-execution/checkpoint";
import { listActiveMailboxTurns } from "@/chat/task-execution/mailbox-turn";
import { getPausedTurnRequest } from "@/chat/task-execution/turn-wake";
import type { InboundMessage } from "@/chat/task-execution/store";

export async function supersedeOpenMailboxTurns(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    conversation: ThreadState;
    threadId: string;
    isStopped?: () => boolean;
    keepTurnId?: string;
  },
): Promise<boolean> {
  return await supersedeTurns(app, {
    ...args,
    turns: (await listActiveMailboxTurns(app, args.threadId)).filter(
      (record) => record.turnId !== args.keepTurnId,
    ),
  });
}

export async function supersedeTurns(
  app: Pick<
    AppContext,
    "config" | "plugins" | "queue" | "slackUsers" | "sql" | "state" | "stores"
  >,
  args: {
    conversation: ThreadState;
    threadId: string;
    isStopped?: () => boolean;
    turns: readonly TurnRecord[];
  },
): Promise<boolean> {
  const pendingAuthorizationActorId =
    args.conversation.processing.pendingAuth?.actorId;
  for (const stale of args.turns) {
    if (args.isStopped?.()) {
      return false;
    }
    // oxlint-disable-next-line no-await-in-loop -- Check for a stop before each Turn ends.
    await abandonTurnRecord(app, {
      threadId: args.threadId,
      turnId: stale.turnId,
      errorMessage: "Turn superseded by new input",
    });
    // oxlint-disable-next-line no-await-in-loop -- Check for a stop before each Turn ends.
    await createTurnLifecycle(app).complete({
      threadId: args.threadId,
      createdAtMs: Date.now(),
      outcome: "cancelled",
      turnId: stale.turnId,
    });
    markTurnClosed({
      conversation: args.conversation,
      nowMs: Date.now(),
      sessionId: stale.turnId,
    });
  }
  const authParked = args.turns.some(
    (record) => record.state === "paused" && record.resumeReason === "auth",
  );
  if (authParked && pendingAuthorizationActorId) {
    await deleteWebAuthorization(app, {
      actorId: pendingAuthorizationActorId,
      threadId: args.threadId,
    });
  }
  return true;
}

export async function supersedeTurnForInput(
  app: Pick<
    AppContext,
    | "attachmentStorage"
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
    threadId: string;
    message: InboundMessage;
  },
): Promise<void> {
  const thread = coerceThreadState(
    await getPersistedThreadState(app, args.threadId),
  );
  const turnId = thread.processing.activeTurnId;
  if (
    !turnId ||
    !(await getPausedTurnRequest(app, {
      threadId: args.threadId,
      turnId,
    }))
  ) {
    return;
  }
  const turn = await getTurnRecord(app, args.threadId, turnId);
  if (!turn?.actor || canJoinTurn(turn, args.message)) return;
  await hydrateThreadMessages(app, {
    conversation: thread,
    threadId: args.threadId,
  });
  await supersedeTurns(app, {
    conversation: thread,
    threadId: args.threadId,
    turns: [turn],
  });
  await persistThreadStateById(app, args.threadId, {
    conversation: thread,
  });
}
