import { QUEUE_SIGNATURE_MAX_AGE_MS } from "@/queue/sign";
import { withThreadEventLock } from "@/thread-events/lock";
import type { EngineContext } from "@/core/engine-context";
import { publishEndedTurns } from "@/core/turn/ended";
import {
  clearWaitReason,
  endExpiredWaits,
  waitExpired,
} from "@/core/turn/wait-state";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema/turns";

export const WAIT_WAKE_KEY_PREFIX = "wait:";

const MAX_WAKE_DELAY_MS = QUEUE_SIGNATURE_MAX_AGE_MS - 10 * 60_000;

export async function clearWait(
  {
    executor,
    queue,
    queueSecret,
    tracer,
  }: Pick<EngineContext, "executor" | "queue" | "queueSecret" | "tracer">,
  {
    conversationId,
    turnId,
    reason,
  }: { conversationId: string; turnId?: string; reason: string },
): Promise<void> {
  const resumed = await executor.transaction(() =>
    withThreadEventLock(executor, conversationId, () =>
      clearWaitReason({ executor }, { conversationId, turnId }, reason),
    ),
  );
  if (resumed) {
    await publishWake({ queue, queueSecret, tracer }, conversationId);
  }
}

export async function announceWait(
  {
    executor,
    queue,
    queueSecret,
    tracer,
    reportTurnEnded,
  }: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "reportTurnEnded"
  >,
  turn: { conversationId: string; turnId: string; stepSeq: number },
  { untilMs, cancelled }: { untilMs: number | undefined; cancelled: string[] },
): Promise<void> {
  if (cancelled.length > 0) {
    await publishEndedTurns(
      { executor, queue, queueSecret, tracer, reportTurnEnded },
      turn.conversationId,
    );
  }
  if (untilMs === undefined) {
    return;
  }
  const delayMs = untilMs - Date.now();
  if (delayMs <= MAX_WAKE_DELAY_MS) {
    await publishWake({ queue, queueSecret, tracer }, turn.conversationId, {
      delayMs: Math.max(0, delayMs),
      idempotencyKey: `${WAIT_WAKE_KEY_PREFIX}${turn.turnId}:${turn.stepSeq}`,
    });
  }
}

export async function expireWaits(
  {
    executor,
    queue,
    queueSecret,
    tracer,
    reportTurnEnded,
  }: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "reportTurnEnded"
  >,
  conversationId: string,
): Promise<string[]> {
  const [due] = await executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(waitExpired(conversationId))
    .limit(1);
  if (!due) {
    return [];
  }
  const ended = await executor.transaction(() =>
    withThreadEventLock(executor, conversationId, () =>
      endExpiredWaits({ executor }, conversationId),
    ),
  );
  await publishEndedTurns(
    { executor, queue, queueSecret, tracer, reportTurnEnded },
    conversationId,
  );
  return ended;
}

export async function findExpiredWaits(
  { executor }: Pick<EngineContext, "executor">,
  { limit }: { limit: number },
): Promise<string[]> {
  const rows = await executor
    .db()
    .selectDistinct({ conversationId: juniorTurns.conversationId })
    .from(juniorTurns)
    .where(waitExpired())
    .limit(limit);
  return rows.map((row) => row.conversationId);
}
