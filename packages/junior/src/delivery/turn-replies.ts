// What a Turn-ended consumer reads when it must act after the Turn's replies
// are sent, as main acts after the reply that Slack accepted: a dispatch's
// outcome, or a Slack receipt's completed reaction.
import { and, asc, eq } from "drizzle-orm";
import type { QueueConsumer } from "@/chat/queue/provider";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurnOutbox } from "@/db/schema";

// Delivery retries a send within a few minutes, so the consumer checks back
// soon.
export const REPLIES_PENDING_RETRY_SECONDS = 10;

/** The Turn still has a reply to send, or to write. */
export class TurnRepliesPendingError extends Error {
  constructor(turnId: string) {
    super(`Turn ${turnId} has replies to send`);
    this.name = "TurnRepliesPendingError";
  }
}

/** One outbox row of a Turn that no longer waits to send. */
export type SettledTurnReply = {
  destinationKey: string;
  eventSeq: number;
  providerMessageId: string | null;
  /** Set when the Destination refused the row. */
  error: string | null;
};

/**
 * The Turn's outbox rows in event order, once none of them waits to send.
 * Throws while one does; `retryWhileRepliesPending` makes that a retry.
 */
export async function settledTurnReplies(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<SettledTurnReply[]> {
  const rows = await executor
    .db()
    .select({
      destinationKey: juniorTurnOutbox.destinationKey,
      eventSeq: juniorTurnOutbox.eventSeq,
      providerMessageId: juniorTurnOutbox.providerMessageId,
      state: juniorTurnOutbox.state,
      error: juniorTurnOutbox.error,
    })
    .from(juniorTurnOutbox)
    .where(eq(juniorTurnOutbox.turnId, turnId))
    .orderBy(asc(juniorTurnOutbox.eventSeq));
  if (rows.some((row) => row.state === "pending")) {
    throw new TurnRepliesPendingError(turnId);
  }
  return rows.map(
    ({ destinationKey, eventSeq, providerMessageId, state, error }) => ({
      destinationKey,
      eventSeq,
      providerMessageId,
      error: state === "failed" ? error : null,
    }),
  );
}

/**
 * Throws `TurnRepliesPendingError` while a reply of the Conversation waits to
 * send, so a consumer wrapped in `retryWhileRepliesPending` checks back.
 */
export async function assertRepliesSettled(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<void> {
  const [row] = await executor
    .db()
    .select({ turnId: juniorTurnOutbox.turnId })
    .from(juniorTurnOutbox)
    .where(
      and(
        eq(juniorTurnOutbox.conversationId, conversationId),
        eq(juniorTurnOutbox.state, "pending"),
      ),
    )
    .limit(1);
  if (row) throw new TurnRepliesPendingError(row.turnId);
}

/**
 * Makes `consumer` deliver its message again soon while the Turn that it
 * reads has replies to send. Other errors keep the consumer's own retry.
 */
export function retryWhileRepliesPending(
  consumer: QueueConsumer,
): QueueConsumer {
  return {
    ...consumer,
    retry: (error, metadata) =>
      error instanceof TurnRepliesPendingError
        ? { afterSeconds: REPLIES_PENDING_RETRY_SECONDS }
        : consumer.retry(error, metadata),
  };
}
