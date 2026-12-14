import { and, asc, eq } from "drizzle-orm";
import type { QueueConsumer } from "@/queue/contract";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurnOutbox } from "@/db/schema";

export const REPLIES_PENDING_RETRY_SECONDS = 10;

export class TurnRepliesPendingError extends Error {
  constructor(turnId: string) {
    super(`Turn ${turnId} has replies to send`);
    this.name = "TurnRepliesPendingError";
  }
}

export type SettledTurnReply = {
  destinationKey: string;
  eventSeq: number;
  providerMessageId: string | null;
  error: string | null;
};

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
