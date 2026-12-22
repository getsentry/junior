import { count, eq } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { appendHostEvents } from "@/core/history/write";
import type { UnreadInput } from "@/core/turn/inbox";
import type {
  InputMessage,
  TakenInputMessage,
} from "@/core/turn/input-messages";
import { juniorTurnInbox } from "@/db/schema/turn-inbox";
import { unseenEvents } from "@/thread-events/store";

export type TurnStartFacts = {
  legacyInputMessages: ReadonlyMap<string, InputMessage>;
};

export function turnStartedKey(turnId: string): string {
  return `turn:${turnId}:started`;
}

export async function startsTurn(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
  unread: readonly UnreadInput[],
): Promise<boolean> {
  if (unread.length === 0) return false;
  const [row] = await executor
    .db()
    .select({ placed: count() })
    .from(juniorTurnInbox)
    .where(eq(juniorTurnInbox.turnId, turnId));
  return unread.length >= (row?.placed ?? 0);
}

export async function writeTurnStarted(
  { executor }: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
  taken: readonly TakenInputMessage[],
): Promise<void> {
  const idempotencyKey = turnStartedKey(turn.turnId);
  const [pending] = await unseenEvents(executor, turn.threadId, [
    { idempotencyKey },
  ]);
  if (!pending) return;
  await appendHostEvents(executor, turn.threadId, turn.turnId, [
    {
      type: "turn_started",
      schemaVersion: 1,
      idempotencyKey,
      createdAtMs: Date.now(),
      payload: {
        turnId: turn.turnId,
        inputMessageIds: taken.map((input) => input.messageId),
      },
    },
  ]);
}
