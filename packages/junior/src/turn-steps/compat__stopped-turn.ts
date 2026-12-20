import { and, asc, inArray, isNotNull } from "drizzle-orm";
import { stopEndsWaitingInputAsTurn } from "@/threads/kind-behavior";
import {
  createSqlThreadEventStore,
  recordInputParticipants,
} from "@/threads/sql/history";
import { turnStartedKey } from "@/core/turn/started";
import { turnTerminalKey } from "@/threads/turn-lifecycle";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import type { TurnSource } from "@/db/schema/turn-inbox";
import { compat__inputMessageEvent } from "./compat__inputs-read";
import { compat__personMessageId } from "./compat__message-id";
import type { HostEngineContext } from "./engine-context";
import { inputSource } from "./input-source";

export async function compat__writeStoppedTurn(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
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
        meta: {
          ...message.data.meta,
          replied: false,
          skippedReason: "turn cancelled",
        },
      },
    };
  });
  await executor.transaction(async () => {
    await createSqlThreadEventStore(executor, state).append(threadId, [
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
    ]);
    await recordInputParticipants(
      executor,
      threadId,
      rows.map(compat__personMessageId),
    );
  });
}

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
