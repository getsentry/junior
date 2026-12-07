// The outbox rows of a Turn: one row per message and Destination for the
// host to send. The commit that writes a step's replies writes their rows
// too, so a reply is never in history without a row that the host finds.
import { randomUUID } from "node:crypto";
import type { EngineContext } from "@/core/engine-context";
import { findTurnPlace } from "@/core/turn/inbox";
import { findTurnReplies } from "@/core/turn/replies";
import { juniorTurnOutbox } from "@/db/schema/turn-outbox";
import type { TurnDestination } from "@/db/schema/turn-inbox";

/** One message to send to one Destination. */
type OutboxRow = {
  eventSeq: number;
  destination: TurnDestination;
  /** The host's key for the exact place that `destination` names. */
  destinationKey: string;
};

/**
 * Adds an outbox row for each message and Destination that has none. A row
 * per Destination lets one message go to several places, each once.
 */
export async function addOutboxRows(
  { executor }: Pick<EngineContext, "executor">,
  turn: { conversationId: string; turnId: string },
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
        conversationId: turn.conversationId,
        turnId: turn.turnId,
        ...row,
        state: "pending" as const,
      })),
    )
    .onConflictDoNothing({
      target: [
        juniorTurnOutbox.conversationId,
        juniorTurnOutbox.eventSeq,
        juniorTurnOutbox.destinationKey,
      ],
    });
}

/**
 * Adds an outbox row for each reply of the Turn that has none, but only while
 * the Turn has a Destination. Call it in the transaction that commits the
 * replies.
 */
export async function recordReplies(
  { executor }: Pick<EngineContext, "executor">,
  turn: { conversationId: string; turnId: string },
): Promise<void> {
  const place = await findTurnPlace({ executor }, turn.turnId);
  if (!place) {
    return;
  }
  const replies = await findTurnReplies(
    { executor },
    turn.conversationId,
    turn.turnId,
  );
  await addOutboxRows(
    { executor },
    turn,
    replies.map((row) => ({ eventSeq: row.seq, ...place })),
  );
}
