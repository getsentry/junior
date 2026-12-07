// A waiting Turn stays open with no lease while other Turns run. It waits on
// opaque host reasons, such as a person's answer. When one clears, or an
// input of its group joins it, it queues again, and a claim runs its next
// step from the stored history. Past `wait_until`, it ends `cancelled` with
// `wait_expired`.
import { QUEUE_SIGNATURE_MAX_AGE_MS } from "@/core/queue-sign";
import { withConversationEventLock } from "@/conversation-events/lock";
import type { EngineContext } from "@/core/engine-context";
import { publishEndedTurns } from "@/core/turn/ended";
import {
  clearWaitReason,
  endExpiredWaits,
  waitExpired,
} from "@/core/turn/wait-state";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema/turns";

/** Starts the idempotency key of the wake that ends a Turn's wait. */
export const WAIT_WAKE_KEY_PREFIX = "wait:";

// The queue drops a message older than its signature, so a wake at a later
// `wait_until` cannot be sent. The sweep ends those waits.
const MAX_WAKE_DELAY_MS = QUEUE_SIGNATURE_MAX_AGE_MS - 10 * 60_000;

/**
 * Clears `reason` for the Conversation, or for one Turn of it. A Turn that
 * waits on it queues again, and the Conversation wakes. With no such Turn,
 * the open Turns record it, so a step that asks to wait on it at its commit
 * queues instead. The record lasts until that Turn's next commit.
 */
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
    withConversationEventLock(executor, conversationId, () =>
      clearWaitReason({ executor }, { conversationId, turnId }, reason),
    ),
  );
  if (resumed) {
    await publishWake({ queue, queueSecret, tracer }, conversationId);
  }
}

/**
 * After a commit made a Turn wait: sends the Turn-ended message of each older
 * waiting Turn that it cancelled, and a wake at `untilMs`, if set, which ends
 * the wait, when the queue can hold it that long. The waiting Turn gets no
 * Turn-ended message: a reply ends a Turn, so it has no reply to send.
 */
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

/**
 * Ends each waiting Turn of the Conversation whose `wait_until` passed, as
 * `cancelled` with `wait_expired`, then sends its Turn-ended message. A Turn
 * that waited before its request drops its unread inputs; none returns to
 * wait.
 */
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
  // Most wakes find nothing, so they take no lock.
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
    withConversationEventLock(executor, conversationId, () =>
      endExpiredWaits({ executor }, conversationId),
    ),
  );
  await publishEndedTurns(
    { executor, queue, queueSecret, tracer, reportTurnEnded },
    conversationId,
  );
  return ended;
}

/** Finds Conversations with a waiting Turn past its `wait_until`. */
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
