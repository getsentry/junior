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
    recordTurnsChanged,
  }: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "tracer" | "recordTurnsChanged"
  >,
  {
    threadId,
    turnId,
    reason,
  }: { threadId: string; turnId?: string; reason: string },
): Promise<void> {
  const resumed = await executor.transaction(() =>
    withThreadEventLock(executor, threadId, async () => {
      const cleared = await clearWaitReason(
        { executor },
        { threadId, turnId },
        reason,
      );
      if (cleared) await recordTurnsChanged({ executor }, threadId);
      return cleared;
    }),
  );
  if (resumed) {
    await publishWake({ queue, queueSecret, tracer }, threadId);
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
  turn: { threadId: string; turnId: string; stepSeq: number },
  { untilMs, cancelled }: { untilMs: number | undefined; cancelled: string[] },
): Promise<void> {
  if (cancelled.length > 0) {
    await publishEndedTurns(
      { executor, queue, queueSecret, tracer, reportTurnEnded },
      turn.threadId,
    );
  }
  if (untilMs === undefined) {
    return;
  }
  const delayMs = untilMs - Date.now();
  if (delayMs <= MAX_WAKE_DELAY_MS) {
    await publishWake({ queue, queueSecret, tracer }, turn.threadId, {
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
    recordTurnsChanged,
  }: Pick<
    EngineContext,
    | "executor"
    | "queue"
    | "queueSecret"
    | "tracer"
    | "reportTurnEnded"
    | "recordTurnsChanged"
  >,
  threadId: string,
): Promise<string[]> {
  const [due] = await executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(waitExpired(threadId))
    .limit(1);
  if (!due) {
    return [];
  }
  const ended = await executor.transaction(() =>
    withThreadEventLock(executor, threadId, async () => {
      const expired = await endExpiredWaits({ executor }, threadId);
      if (expired.length > 0) await recordTurnsChanged({ executor }, threadId);
      return expired;
    }),
  );
  await publishEndedTurns(
    { executor, queue, queueSecret, tracer, reportTurnEnded },
    threadId,
  );
  return ended;
}

export async function findExpiredWaits(
  { executor }: Pick<EngineContext, "executor">,
  { limit }: { limit: number },
): Promise<string[]> {
  const rows = await executor
    .db()
    .selectDistinct({ threadId: juniorTurns.threadId })
    .from(juniorTurns)
    .where(waitExpired())
    .limit(limit);
  return rows.map((row) => row.threadId);
}
