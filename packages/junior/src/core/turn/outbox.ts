import { randomUUID } from "node:crypto";
import type { EngineContext } from "@/core/engine-context";
import { findTurnPlace } from "@/core/turn/inbox";
import { findTurnReplies } from "@/core/turn/replies";
import { juniorTurnOutbox } from "@/db/schema/turn-outbox";
import type { TurnDestination } from "@/db/schema/turn-inbox";

type OutboxRow = {
  eventSeq: number;
  destination: TurnDestination;
  destinationKey: string;
};

export async function addOutboxRows(
  { executor }: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
  rows: OutboxRow[],
): Promise<void> {
  if (rows.length === 0) {
    return;
  }
  await executor
    .db()
    .insert(juniorTurnOutbox)
    .values(
      rows.map((row) => ({
        id: randomUUID(),
        threadId: turn.threadId,
        turnId: turn.turnId,
        ...row,
        state: "pending" as const,
      })),
    )
    .onConflictDoNothing({
      target: [
        juniorTurnOutbox.threadId,
        juniorTurnOutbox.eventSeq,
        juniorTurnOutbox.destinationKey,
      ],
    });
}

export async function recordReplies(
  { executor }: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
): Promise<void> {
  const place = await findTurnPlace({ executor }, turn.turnId);
  if (!place) {
    return;
  }
  const replies = await findTurnReplies(
    { executor },
    turn.threadId,
    turn.turnId,
  );
  await addOutboxRows(
    { executor },
    turn,
    replies.map((row) => ({ eventSeq: row.seq, ...place })),
  );
}
