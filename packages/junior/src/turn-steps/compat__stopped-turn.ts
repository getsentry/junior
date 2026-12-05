// Compat: exists only so main's readers keep working; delete it once they
// read `junior_turns`. Main's worker still runs a web input that waits when
// a stop lands, as a Turn that ends cancelled at once
// (chat/task-execution/turn-cancel.ts:completeCancelledConversationTurn).
// Core's stop drops that input, so this writes main's rows for it.
import { and, asc, inArray, isNotNull } from "drizzle-orm";
import { stopEndsWaitingInputAsTurn } from "@/chat/conversations/kind-behavior";
import { createSqlConversationEventStore } from "@/chat/conversations/sql/history";
import { turnStartedKey } from "@/chat/conversations/turn-keys";
import { turnTerminalKey } from "@/chat/conversations/turn-lifecycle";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import type { TurnSource } from "@/db/schema/turn-inbox";
import { compat__inputMessageEvent } from "./compat__inputs-read";
import { compat__personMessageId } from "./compat__message-id";
import type { HostEngineContext } from "./engine-context";
import { inputSource } from "./input-source";

/**
 * Compat: writes the messages of the web inputs that a stop drops while no
 * stopped Turn has started, then main's `turn_started` and cancelled
 * `turn_completed` for them. Its keys make a second run write nothing.
 */
export async function compat__writeStoppedTurn(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  conversationId: string,
  stoppedTurnIds: readonly string[],
  dropped: ReadonlyArray<{ inputId: string; source: TurnSource }>,
): Promise<void> {
  const inputIds = dropped
    .filter((input) => stopEndsWaitingInputAsTurn(input.source.kind))
    .map((input) => input.inputId);
  if (inputIds.length === 0 || (await anyStarted(executor, stoppedTurnIds))) {
    return;
  }
  const rows = await executor
    .db()
    .select({
      inputId: juniorTurnInbox.id,
      actorIdentityId: juniorTurnInbox.actorIdentityId,
      payload: juniorTurnInbox.payload,
      sentAt: juniorTurnInbox.sentAt,
      source: juniorTurnInbox.source,
    })
    .from(juniorTurnInbox)
    .where(inArray(juniorTurnInbox.id, [...inputIds]))
    .orderBy(
      asc(juniorTurnInbox.sentAt),
      asc(juniorTurnInbox.createdAt),
      asc(juniorTurnInbox.idempotencyKey),
    );
  const [first] = rows;
  if (!first) {
    return;
  }
  const turnId = `compat_stopped_${first.inputId}`;
  const nowMs = Date.now();
  const messages = rows.map((row, index) => {
    const message = compat__inputMessageEvent(row, index === 0);
    return {
      ...message,
      data: {
        ...message.data,
        // Main's cancelled Turn marks its input as skipped.
        meta: {
          ...message.data.meta,
          replied: false,
          skippedReason: "turn cancelled",
        },
      },
    };
  });
  await createSqlConversationEventStore(executor, state).append(
    conversationId,
    [
      ...messages,
      {
        idempotencyKey: turnStartedKey(turnId),
        createdAtMs: nowMs,
        data: {
          type: "turn_started" as const,
          turnId,
          inputMessageIds: rows.map(compat__personMessageId),
          surface:
            inputSource(first.source).kind === "slack"
              ? ("slack" as const)
              : ("api" as const),
        },
      },
      {
        idempotencyKey: turnTerminalKey(turnId),
        createdAtMs: nowMs,
        data: {
          type: "turn_completed" as const,
          turnId,
          outcome: "cancelled" as const,
        },
      },
    ],
  );
}

// Main's worker that runs a Turn at the stop drops the stopped waiting
// messages without running them
// (chat/task-execution/state.ts:2173 completeConversationStop).
async function anyStarted(
  executor: HostEngineContext["executor"],
  turnIds: readonly string[],
): Promise<boolean> {
  if (turnIds.length === 0) {
    return false;
  }
  const [started] = await executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        inArray(juniorTurns.id, [...turnIds]),
        isNotNull(juniorTurns.startedAt),
      ),
    )
    .limit(1);
  return started !== undefined;
}
