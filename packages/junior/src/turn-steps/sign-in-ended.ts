import { getAppContext } from "@/app/context";
// What a core Turn's end leaves to do for the sign-ins it asked for and
// that were never completed, such as after its wait expired, a stop, or a
// newer Turn's wait of the same person. Main posts nothing for these ends
// (`chat/task-execution/turn-cancel.ts`, `supersede-turns.ts`,
// `abandonReplacedPendingAuth`), so this posts nothing either.
import {
  deleteWebAuthorization,
  getWebAuthorization,
} from "@/chat/conversations/web-authorization";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { setConversationStatus } from "@/chat/conversations/sql/stored-status";
import { mapBounded } from "@/chat/fan-out";
import type { EngineContext } from "@/core/engine-context";
import type { TurnEndedMessage } from "@/core/turn/ended";
import { findTurn } from "@/core/turn/state";

/**
 * After a core Turn ended with a sign-in request still open: closes the web
 * sign-in prompt of each person who asked, unless the prompt now holds
 * another Turn's link, and moves a cancelled Turn's Conversation off
 * `needs_input` when no sign-in wait is left.
 */
export async function endOpenSignIns(
  ctx: Pick<EngineContext, "executor" | "state">,
  { conversationId, turnId }: TurnEndedMessage,
): Promise<void> {
  const turn = await findTurn(ctx, turnId);
  if (!turn) return;
  const users = await openRequestUsers(ctx, conversationId, turnId);
  if (users.size === 0) return;
  await mapBounded([...users], (actorId) =>
    closeWebPrompt({ actorId, conversationId, turnId }),
  );
  if (turn.state === "cancelled") {
    // A cancelled Turn's end sets no status. Without it, a wait that ended
    // with no sign-in would show `needs_input` until the next event.
    await setConversationStatus(ctx.executor.db(), [conversationId], {
      status: "idle",
      replaces: "needs_input",
      endedTurnId: turnId,
    });
  }
}

// The people with a request of this Turn that no completion came after.
async function openRequestUsers(
  { executor, state }: Pick<EngineContext, "executor" | "state">,
  conversationId: string,
  turnId: string,
): Promise<Set<string>> {
  const store = createSqlConversationEventStore(executor, state);
  const [requested, completed] = await Promise.all([
    store.loadEventsOfType(conversationId, "authorization_requested"),
    store.loadEventsOfType(conversationId, "authorization_completed"),
  ]);
  const completedAt = new Map<string, number>();
  for (const { data, seq } of completed) {
    if (data.type === "authorization_completed") {
      completedAt.set(data.authorizationId, seq);
    }
  }
  const users = new Set<string>();
  for (const { data, seq } of requested) {
    if (
      data.type === "authorization_requested" &&
      data.turnId === turnId &&
      (completedAt.get(data.authorizationId) ?? -1) < seq
    ) {
      users.add(data.actorId);
    }
  }
  return users;
}

// The prompt is one per person and holds their newest link. A newer Turn of
// theirs may have replaced it before it parks, also before a redelivered end
// of this Turn, so the prompt closes only while it holds this Turn's link.
// The newer Turn's own end closes its prompt.
async function closeWebPrompt(args: {
  actorId: string;
  conversationId: string;
  turnId: string;
}): Promise<void> {
  const prompt = await getWebAuthorization(getAppContext(), args);
  if (!prompt) return;
  if (prompt.turnId && prompt.turnId !== args.turnId) return;
  await deleteWebAuthorization(getAppContext(), args);
}
