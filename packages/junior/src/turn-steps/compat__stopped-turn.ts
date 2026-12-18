import { and, inArray, isNotNull } from "drizzle-orm";
import { stopEndsWaitingInputAsTurn } from "@/threads/kind-behavior";
import { createSqlThreadEventStore } from "@/threads/sql/history";
import { turnTerminalKey } from "@/threads/turn-lifecycle";
import { juniorTurnInbox, juniorTurns } from "@/db/schema";
import type { TurnSource } from "@/db/schema/turn-inbox";
import { compat__unwrittenInputEvents } from "./compat__inputs-read";
import type { HostEngineContext } from "./engine-context";
import { turnInputPayloadSchema } from "./input-payload";

export async function compat__writeStoppedTurn(
  { executor, state }: Pick<HostEngineContext, "executor" | "state">,
  threadId: string,
  stoppedTurnIds: readonly string[],
  dropped: ReadonlyArray<{
    inputId: string;
    source: TurnSource;
    payload: unknown;
  }>,
  returnedToUserIds: readonly string[],
): Promise<void> {
  const ended = dropped.filter((input) =>
    stopEndsWaitingInputAsTurn(input.source.kind),
  );
  const returned = (input: { payload: unknown }) => {
    const { actor } = turnInputPayloadSchema.parse(input.payload);
    return actor.platform === "web" && returnedToUserIds.includes(actor.userId);
  };
  const inputIds = (
    ended.some(returned) && (await anyStarted(executor, stoppedTurnIds))
      ? ended.filter((input) => !returned(input))
      : ended
  ).map((input) => input.inputId);
  if (inputIds.length === 0) {
    return;
  }
  const started = await compat__unwrittenInputEvents(
    { executor },
    (firstInputId) => `compat_stopped_${firstInputId}`,
    inArray(juniorTurnInbox.id, inputIds),
    "turn cancelled",
  );
  if (!started) {
    return;
  }
  const { turnId } = started;
  await createSqlThreadEventStore(executor, state).append(threadId, [
    ...started.events,
    {
      idempotencyKey: turnTerminalKey(turnId),
      createdAtMs: Date.now(),
      data: {
        type: "turn_completed" as const,
        turnId,
        outcome: "cancelled" as const,
      },
    },
  ]);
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
