// The queue message that says a Turn ended. Core sends it until it records a
// send in `end_published_at`, so a handler gets it at least once and must be
// safe to run twice. Core does not know who handles it: the host does what
// follows the Turn, such as sending its replies from the outbox. A handler
// reads only what the end committed.
import { and, asc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import * as z from "zod";
import type {
  QueueConsumer,
  QueueMessageMetadata,
} from "@/chat/queue/provider";
import type { EngineContext } from "@/core/engine-context";
import { signedTopic } from "@/core/queue";
import { reportTurnsEnded, type TurnLastReply } from "@/core/turn/end-report";
import { markEndsPublished } from "@/core/turn/state";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import { juniorTurns } from "@/db/schema/turns";

const turnEndedMessageSchema = z
  .object({
    conversationId: z.string().min(1),
    turnId: z.string().min(1),
    traceContext: z
      .object({ sentryTrace: z.string().min(1) })
      .strict()
      .optional(),
  })
  .strict();

/** The Turn that ended, and its Conversation. */
export type TurnEndedMessage = { conversationId: string; turnId: string };

const turnEndedTopic = signedTopic<TurnEndedMessage>({
  topic: TURN_ENDED_TOPIC,
  sign: {
    context: "junior.turn_ended.v1",
    schema: turnEndedMessageSchema,
    signatureVersion: "v1",
    parts: (message) => [
      message.conversationId,
      message.turnId,
      message.traceContext?.sentryTrace ?? "",
    ],
  },
  onRejected: (attributes, log) =>
    log.warn("turn.ended.queue_message.rejected", attributes),
  attributes: (message) => ({
    "app.turn.id": message.turnId,
    "gen_ai.conversation.id": message.conversationId,
  }),
});

/**
 * Sends the message that the Turn ended. Only `publishEndedTurns` sends it,
 * so each send is recorded.
 */
export async function publishTurnEnded(
  ctx: Pick<EngineContext, "queue" | "queueSecret">,
  message: TurnEndedMessage,
): Promise<void> {
  await turnEndedTopic.publish(ctx, message);
}

/**
 * Sends each unsent Turn-ended message of the Conversation, then records
 * them sent and reports each Turn that this call recorded, `lastReply` with
 * its Turn. Sending first gives at-least-once delivery: a failed send
 * throws, records nothing, and a later call sends again.
 */
export async function publishEndedTurns(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "reportTurnEnded"
  >,
  conversationId: string,
  lastReply?: TurnLastReply,
): Promise<void> {
  const unsent = await findUnpublishedEnds(ctx, conversationId);
  for (const turnId of unsent) {
    // oxlint-disable-next-line no-await-in-loop -- A Conversation has few unsent ends.
    await publishTurnEnded(ctx, { conversationId, turnId });
  }
  // Two callers can both send, but only one records each Turn, so each end
  // is reported once.
  await reportTurnsEnded(ctx, await markEndsPublished(ctx, unsent), lastReply);
}

/** The ended Turns of the Conversation with no Turn-ended message sent. */
async function findUnpublishedEnds(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<string[]> {
  const rows = await executor
    .db()
    .select({ turnId: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        isNotNull(juniorTurns.endedAt),
        isNull(juniorTurns.endPublishedAt),
      ),
    )
    .orderBy(asc(juniorTurns.endedAt));
  return rows.map((row) => row.turnId);
}

/**
 * Finds Turns that ended more than `staleMs` ago with no Turn-ended message
 * sent, oldest first, for the sweep.
 */
export async function findStaleUnpublishedEnds(
  { executor }: Pick<EngineContext, "executor">,
  { staleMs, limit }: { staleMs: number; limit: number },
): Promise<
  Array<{ conversationId: string; turnId: string; stalledMs: number }>
> {
  const rows = await executor
    .db()
    .select({
      conversationId: juniorTurns.conversationId,
      turnId: juniorTurns.id,
      endedAt: juniorTurns.endedAt,
    })
    .from(juniorTurns)
    .where(
      and(
        isNotNull(juniorTurns.endedAt),
        isNull(juniorTurns.endPublishedAt),
        lt(
          juniorTurns.endedAt,
          sql`now() - make_interval(secs => ${staleMs / 1000})`,
        ),
      ),
    )
    .orderBy(asc(juniorTurns.endedAt))
    .limit(limit);
  const nowMs = Date.now();
  return rows.map(({ conversationId, turnId, endedAt }) => ({
    conversationId,
    turnId,
    stalledMs: endedAt ? Math.max(0, nowMs - endedAt.getTime()) : 0,
  }));
}

/** Handles one message that a Turn ended, inside the `queue.process` span. */
export type HandleTurnEnded = (
  message: TurnEndedMessage,
  metadata: QueueMessageMetadata,
) => Promise<void>;

/**
 * Reads the messages that a Turn ended: it checks that core sent each one,
 * then calls `handle`. It acknowledges a message with a bad or expired
 * signature and retries one that cannot be checked yet. The host mounts the
 * consumer on its queue provider.
 */
export function readTurnEndedMessages(
  ctx: Pick<EngineContext, "queue" | "leaseMs" | "queueSecret" | "log">,
  handle: HandleTurnEnded,
): QueueConsumer {
  return turnEndedTopic.consumer(ctx, (message, metadata) =>
    handle(
      { conversationId: message.conversationId, turnId: message.turnId },
      metadata,
    ),
  );
}
