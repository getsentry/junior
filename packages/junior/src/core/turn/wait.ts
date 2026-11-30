// A waiting Turn stays open with no lease while other Turns run. It waits on
// opaque host reasons, such as a sign-in. When one clears, or an input of its
// group joins it, it queues again, and a claim runs its next step from the
// stored history. Past `wait_until`, it ends `cancelled` with `wait_expired`.
import { QUEUE_SIGNATURE_MAX_AGE_MS } from "@/chat/queue/sign";
import { withConversationEventLock } from "@/conversation-events/lock";
import type { EngineContext } from "@/core/engine-context";
import { reportTurnsEnded } from "@/core/turn/end-report";
import { publishTurnEnded } from "@/core/turn/ended";
import {
  clearWaitReason,
  endExpiredWaits,
  waitExpired,
} from "@/core/turn/wait-state";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema";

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
  }: Pick<EngineContext, "executor" | "queue" | "queueSecret">,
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
    await publishWake({ queue, queueSecret }, conversationId);
  }
}

/**
 * After a commit made a Turn wait: sends the Turn-ended message of each older
 * waiting Turn that it cancelled, and a wake at `untilMs`, which ends the
 * wait, when the queue can hold it that long. The waiting Turn gets no
 * Turn-ended message: a reply ends a Turn, so it has no reply to send.
 */
export async function announceWait(
  {
    executor,
    queue,
    queueSecret,
    reportTurnEnded,
  }: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "reportTurnEnded"
  >,
  turn: { conversationId: string; turnId: string; stepSeq: number },
  { untilMs, cancelled }: { untilMs: number; cancelled: string[] },
): Promise<void> {
  for (const turnId of cancelled) {
    // oxlint-disable-next-line no-await-in-loop -- Few Turns wait on one reason.
    await publishTurnEnded(
      { queue, queueSecret },
      { conversationId: turn.conversationId, turnId },
    );
  }
  await reportTurnsEnded({ executor, reportTurnEnded }, cancelled);
  const delayMs = untilMs - Date.now();
  if (delayMs <= MAX_WAKE_DELAY_MS) {
    await publishWake({ queue, queueSecret }, turn.conversationId, {
      delayMs: Math.max(0, delayMs),
      idempotencyKey: `wait:${turn.turnId}:${turn.stepSeq}`,
    });
  }
}

/**
 * Ends each waiting Turn of the Conversation whose `wait_until` passed, as
 * `cancelled` with `wait_expired`, then sends its Turn-ended message. A
 * waiting Turn has read all of its inputs, so none returns to wait.
 */
export async function expireWaits(
  {
    executor,
    queue,
    queueSecret,
    reportTurnEnded,
  }: Pick<
    EngineContext,
    "executor" | "queue" | "queueSecret" | "reportTurnEnded"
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
  for (const turnId of ended) {
    // oxlint-disable-next-line no-await-in-loop -- Few Turns of one Conversation wait.
    await publishTurnEnded({ queue, queueSecret }, { conversationId, turnId });
  }
  await reportTurnsEnded({ executor, reportTurnEnded }, ended);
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
