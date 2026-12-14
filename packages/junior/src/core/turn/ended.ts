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

export async function publishTurnEnded(
  ctx: Pick<EngineContext, "queue" | "queueSecret" | "tracer">,
  message: TurnEndedMessage,
): Promise<void> {
  await turnEndedTopic.publish(ctx, message);
}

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
  await reportTurnsEnded(ctx, await markEndsPublished(ctx, unsent));
}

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

export type HandleTurnEnded = (
  message: TurnEndedMessage,
  metadata: QueueMessageMetadata,
) => Promise<void>;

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

export type TurnEndedTry = { finalAttempt: boolean };

export type HandleTurnEndedWork = (
  message: TurnEndedMessage,
  metadata: QueueMessageMetadata,
  attempt: TurnEndedTry,
) => Promise<void>;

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
      await beforeDone?.(message);
      await finishEndWork(ctx, message);
      throw error;
    }
    await beforeDone?.(message);
    await finishEndWork(ctx, message);
  });
}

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

export async function resendUnhandledEnd(
  ctx: Pick<EngineContext, "executor" | "queue" | "queueSecret" | "tracer">,
  message: TurnEndedMessage,
): Promise<void> {
  await publishTurnEnded(ctx, message);
  await markEndsPublished(ctx, [message.turnId], { resent: true });
}
