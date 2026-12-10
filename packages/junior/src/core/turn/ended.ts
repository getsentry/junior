// The queue message that says a Turn ended. Core sends it until it records a
// send in `end_published_at`, so a handler gets it at least once and must be
// safe to run twice. Core does not know who handles it: the host does what
// follows the Turn, such as sending its replies from the outbox. A handler
// reads only what the end committed.
import { and, asc, eq, isNotNull, isNull, lt, sql } from "drizzle-orm";
import * as z from "zod";
import type { QueueConsumer, QueueMessageMetadata } from "@/queue/contract";
import type { EngineContext } from "@/core/engine-context";
import { signedTopic } from "@/core/queue";
import { reportTurnsEnded } from "@/core/turn/end-report";
import {
  countEndWorkAttempt,
  findOpenTurn,
  markEndsPublished,
  markEndWorkDone,
} from "@/core/turn/state";
import { TURN_ENDED_TOPIC } from "@/core/turn/topic";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema/turns";

const turnEndedMessageSchema = z
  .object({
    conversationId: z.string().min(1),
    turnId: z.string().min(1),
    traceContext: z
      .object({ trace: z.string().min(1) })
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
      message.traceContext?.trace ?? "",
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
  ctx: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
  message: TurnEndedMessage,
): Promise<void> {
  await turnEndedTopic.publish(ctx, message);
}

/**
 * Sends the Turn-ended message of each ended Turn of the Conversation that
 * has none sent yet, then records them sent and reports each Turn that this
 * call recorded. Sending before recording gives at-least-once delivery: a
 * failed send throws, records nothing, and a later call sends again.
 */
export async function publishEndedTurns(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "reportTurnEnded"
  >,
  conversationId: string,
): Promise<void> {
  const unsent = await findUnpublishedEnds(ctx, conversationId);
  for (const turnId of unsent) {
    // oxlint-disable-next-line no-await-in-loop -- A Conversation has few unsent ends.
    await publishTurnEnded(ctx, { conversationId, turnId });
  }
  // Two callers can both send, but only one records each Turn, so each end
  // is reported once.
  await reportTurnsEnded(ctx, await markEndsPublished(ctx, unsent));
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
  ctx: Pick<
    EngineContext,
    "queue" | "leaseMs" | "queueSecret" | "log" | "tracer"
  >,
  handle: HandleTurnEnded,
): QueueConsumer {
  return turnEndedTopic.consumer(ctx, (message, metadata) =>
    handle(
      { conversationId: message.conversationId, turnId: message.turnId },
      metadata,
    ),
  );
}

/** Says whether this try of the Turn-ended work is its last allowed one. */
export type TurnEndedTry = { finalAttempt: boolean };

/** Runs the Turn-ended work that the Conversation's next Turn waits for. */
export type HandleTurnEndedWork = (
  message: TurnEndedMessage,
  metadata: QueueMessageMetadata,
  attempt: TurnEndedTry,
) => Promise<void>;

/**
 * Reads the Turn-ended messages for the one consumer that the next Turn
 * waits for (`endWorkPending`), counting tries in `end_handle_attempts`
 * across sweep resends. When `handle` returns, or its last try throws, it
 * runs `beforeDone`, records the work done and wakes the Conversation. It
 * skips a Turn that has not ended, or whose work is done.
 */
export function readTurnEndedWork(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "leaseMs" | "queueSecret" | "log" | "tracer"
  >,
  handle: HandleTurnEndedWork,
  {
    maxAttempts,
    beforeDone,
  }: {
    maxAttempts: number;
    /** When it throws, the work stays pending and the message retries. */
    beforeDone?: (message: TurnEndedMessage) => Promise<void>;
  },
): QueueConsumer {
  return readTurnEndedMessages(ctx, async (message, metadata) => {
    const attempts = await countEndWorkAttempt(ctx, message.turnId);
    if (attempts === undefined) {
      return;
    }
    const finalAttempt = attempts >= maxAttempts;
    try {
      await handle(message, metadata, { finalAttempt });
    } catch (error) {
      if (!finalAttempt) {
        throw error;
      }
      // The last try failed. The next Turn still starts, and the error still
      // reaches the queue, whose redelivery finds the work finished.
      await beforeDone?.(message);
      await finishEndWork(ctx, message);
      throw error;
    }
    await beforeDone?.(message);
    await finishEndWork(ctx, message);
  });
}

// Records the Turn's end work finished, then wakes the Conversation when its
// next Turn waits for it.
async function finishEndWork(
  ctx: Pick<EngineContext, "executor" | "queue" | "queueSecret" | "tracer">,
  message: TurnEndedMessage,
): Promise<void> {
  await markEndWorkDone(ctx, message.turnId);
  const open = await findOpenTurn(ctx, message.conversationId);
  if (open?.state === "queued") {
    await publishWake(ctx, message.conversationId, {
      idempotencyKey: `end-handled:${message.turnId}`,
    });
  }
}

/**
 * Finds Turns whose Turn-ended message went out more than `staleMs` ago and
 * whose end work has not finished, oldest first, for the sweep: the message
 * was lost, or the queue dropped it before the work's last try.
 */
export async function findStaleUnhandledEnds(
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
      endPublishedAt: juniorTurns.endPublishedAt,
    })
    .from(juniorTurns)
    .where(
      and(
        isNotNull(juniorTurns.endedAt),
        isNull(juniorTurns.endHandledAt),
        lt(
          juniorTurns.endPublishedAt,
          sql`now() - make_interval(secs => ${staleMs / 1000})`,
        ),
      ),
    )
    .orderBy(asc(juniorTurns.endPublishedAt))
    .limit(limit);
  const nowMs = Date.now();
  return rows.map(({ conversationId, turnId, endPublishedAt }) => ({
    conversationId,
    turnId,
    stalledMs: endPublishedAt
      ? Math.max(0, nowMs - endPublishedAt.getTime())
      : 0,
  }));
}

/**
 * Sends again the Turn-ended message of a Turn whose end work is not done,
 * and moves its send time, so the next sweep waits the full stale time and
 * resends do not use up the work's tries.
 */
export async function resendUnhandledEnd(
  ctx: Pick<EngineContext, "executor" | "queue" | "queueSecret" | "tracer">,
  message: TurnEndedMessage,
): Promise<void> {
  await publishTurnEnded(ctx, message);
  await markEndsPublished(ctx, [message.turnId], { resent: true });
}
