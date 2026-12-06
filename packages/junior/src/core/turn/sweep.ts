// The last resort for Turns, inputs and Turn-ended messages that nothing
// else will reach. Every change writes first and publishes after, so a crash
// between the two leaves the work waiting forever. The sweep wakes the
// Conversation again, or sends the message, once. A false find costs one
// message. Each find is a warning: a publish or a redelivery is failing.
import { and, eq, lt, notExists, or, sql } from "drizzle-orm";
import type { EngineContext, EngineLogEvent } from "@/core/engine-context";
import {
  findStaleUnhandledEnds,
  findStaleUnpublishedEnds,
  publishEndedTurns,
  resendUnhandledEnd,
} from "@/core/turn/ended";
import { findUnplacedConversations } from "@/core/turn/inbox";
import { endWorkPending, turnAhead } from "@/core/turn/run-order";
import { pastNotBefore } from "@/core/turn/state";
import { expireWaits, findExpiredWaits } from "@/core/turn/wait";
import { publishWake } from "@/core/turn/wake";
import { juniorTurns } from "@/db/schema/turns";

// Longer than any delay that core asks of the queue, so a Turn or input this
// old is stalled, not waiting.
const STALE_MS = 5 * 60_000;
const BATCH = 100;

type Stalled = {
  turnId?: string;
  conversationId: string;
  reason: string;
  stalledMs: number;
};

/**
 * Wakes, once each, the Conversations of Turns that no message will reach
 * and of inputs that no placement will reach, ends expired waits, and sends
 * the Turn-ended messages that are not sent, or whose work has not finished.
 */
export async function sweepTurns(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "reportTurnEnded" | "queueSecret" | "tracer" | "log"
  >,
): Promise<void> {
  await ctx.tracer.withSpan(
    "turn.sweep",
    {},
    async (span) => {
      const options = { staleMs: STALE_MS, limit: BATCH };
      const [turns, unplaced, expired, unpublished, unhandled] =
        await Promise.all([
          findStalledTurns(ctx, options),
          findUnplacedConversations(ctx, options),
          findExpiredWaits(ctx, { limit: BATCH }),
          findStaleUnpublishedEnds(ctx, options),
          findStaleUnhandledEnds(ctx, options),
        ]);
      // A wait too long for a queue delay ends here. The heartbeat runs the
      // sweep each minute.
      let ended = 0;
      for (const conversationId of expired) {
        // oxlint-disable-next-line no-await-in-loop -- Each takes its Conversation's lock, one at a time.
        ended += (await expireWaits(ctx, conversationId)).length;
      }
      const published = new Set<string>();
      for (const found of unpublished) {
        if (!published.has(found.conversationId)) {
          published.add(found.conversationId);
          // oxlint-disable-next-line no-await-in-loop -- The sweep stops at the first failed send, so a down queue fails it once.
          await publishEndedTurns(ctx, found.conversationId);
        }
        reportRequeued(ctx, { ...found, reason: "end_unpublished" });
      }
      // The next Turn waits for this work, so a lost message would hold it.
      for (const found of unhandled) {
        // oxlint-disable-next-line no-await-in-loop -- The sweep stops at the first failed send, so a down queue fails it once.
        await resendUnhandledEnd(ctx, {
          conversationId: found.conversationId,
          turnId: found.turnId,
        });
        reportRequeued(ctx, { ...found, reason: "end_unhandled" });
      }
      const byConversation = new Map<string, Stalled>();
      for (const found of [
        ...turns,
        ...unplaced.map((conversation) => ({
          ...conversation,
          reason: "input_unplaced",
        })),
      ]) {
        if (!byConversation.has(found.conversationId)) {
          byConversation.set(found.conversationId, found);
        }
      }
      for (const found of byConversation.values()) {
        // oxlint-disable-next-line no-await-in-loop -- The sweep stops at the first failed send, so a down queue fails it once.
        await publishWake(ctx, found.conversationId);
        reportRequeued(ctx, found);
      }
      span.setAttributes({
        "app.turn.sweep.requeued": byConversation.size,
        "app.turn.sweep.wait_expired": ended,
        "app.turn.sweep.batch_full":
          turns.length === BATCH ||
          unplaced.length === BATCH ||
          expired.length === BATCH ||
          unpublished.length === BATCH ||
          unhandled.length === BATCH,
      });
    },
    { newTrace: true },
  );
}

function reportRequeued(
  { log, tracer }: Pick<EngineContext, "log" | "tracer">,
  found: Stalled,
): void {
  tracer.countMetric("turn.sweep.requeued", {
    "app.turn.sweep.reason": found.reason,
  });
  const attributes = {
    "app.turn.id": found.turnId,
    "gen_ai.conversation.id": found.conversationId,
    "app.turn.engine": "core",
  };
  log.warn("turn.sweep.requeued", {
    ...attributes,
    "app.turn.sweep.reason": found.reason,
    "app.turn.sweep.stalled_ms": found.stalledMs,
  });
  // Main's names for the same finds (chat/task-execution/heartbeat.ts:129,
  // :151): a lease that expired, and work that waited with no wake.
  const mainEvent = MAIN_REQUEUE_EVENTS[found.reason];
  if (mainEvent) {
    log.warn(mainEvent, attributes);
  }
}

const MAIN_REQUEUE_EVENTS: Record<string, EngineLogEvent | undefined> = {
  lease_expired: "conversation.work.lease_expired.requeued",
  queued_lost: "conversation.work.pending.requeued",
  input_unplaced: "conversation.work.pending.requeued",
};

/** A Turn that no queue message will touch again. */
type StalledTurn = {
  turnId: string;
  conversationId: string;
  reason: "queued_lost" | "lease_expired";
  stalledMs: number;
};

/**
 * Finds Turns that a claim could take now but that no wake is likely to
 * reach: the next queued Turn of its Conversation, unchanged for `staleMs`
 * and past its `not_before`, and running Turns whose lease expired `staleMs`
 * ago. The queue redelivers a dead invocation's wake soon after its lease
 * expires, so only a Turn that missed that redelivery is stalled.
 */
async function findStalledTurns(
  { executor }: Pick<EngineContext, "executor">,
  { staleMs, limit }: { staleMs: number; limit: number },
): Promise<StalledTurn[]> {
  const staleBefore = sql`now() - make_interval(secs => ${staleMs / 1000})`;
  const rows = await executor
    .db()
    .select({
      turnId: juniorTurns.id,
      conversationId: juniorTurns.conversationId,
      state: juniorTurns.state,
      updatedAt: juniorTurns.updatedAt,
      leaseExpiresAt: juniorTurns.leaseExpiresAt,
    })
    .from(juniorTurns)
    .where(
      or(
        and(
          eq(juniorTurns.state, "queued"),
          lt(juniorTurns.updatedAt, staleBefore),
          pastNotBefore(),
          notExists(turnAhead({ executor })),
          notExists(endWorkPending({ executor })),
        ),
        and(
          eq(juniorTurns.state, "running"),
          lt(juniorTurns.leaseExpiresAt, staleBefore),
        ),
      ),
    )
    .limit(limit);
  const nowMs = Date.now();
  return rows.map((row) => {
    const since =
      row.state === "running" && row.leaseExpiresAt
        ? row.leaseExpiresAt
        : row.updatedAt;
    return {
      turnId: row.turnId,
      conversationId: row.conversationId,
      reason: row.state === "running" ? "lease_expired" : "queued_lost",
      stalledMs: Math.max(0, nowMs - since.getTime()),
    };
  });
}
