// The last resort for Turns, inputs and Turn-ended messages that nothing
// else will reach. Every change writes first and publishes after, so a crash
// between the two leaves the work waiting forever. The sweep wakes the
// Conversation again, or sends the message, once. A false find costs one
// message. Each find is a warning: a publish or a redelivery is failing.
import type { EngineContext, EngineLogger } from "@/core/engine-context";
import { countMetric, withSpan } from "@/core/telemetry";
import { findStaleUnpublishedEnds, publishEndedTurns } from "@/core/turn/ended";
import { findUnplacedConversations } from "@/core/turn/inbox";
import { findStalledTurns } from "@/core/turn/state";
import { expireWaits, findExpiredWaits } from "@/core/turn/wait";
import { publishWake } from "@/core/turn/wake";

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
 * the Turn-ended messages that are not sent.
 */
export async function sweepTurns(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "reportTurnEnded" | "queueSecret" | "log"
  >,
): Promise<void> {
  await withSpan(
    "turn.sweep",
    {},
    async (span) => {
      const options = { staleMs: STALE_MS, limit: BATCH };
      const [turns, unplaced, expired, unpublished] = await Promise.all([
        findStalledTurns(ctx, options),
        findUnplacedConversations(ctx, options),
        findExpiredWaits(ctx, { limit: BATCH }),
        findStaleUnpublishedEnds(ctx, options),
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
        reportRequeued(ctx.log, { ...found, reason: "end_unpublished" });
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
        reportRequeued(ctx.log, found);
      }
      span.setAttributes({
        "app.turn.sweep.requeued": byConversation.size,
        "app.turn.sweep.wait_expired": ended,
        "app.turn.sweep.batch_full":
          turns.length === BATCH ||
          unplaced.length === BATCH ||
          expired.length === BATCH ||
          unpublished.length === BATCH,
      });
    },
    { newTrace: true },
  );
}

function reportRequeued(log: EngineLogger, found: Stalled): void {
  countMetric("turn.sweep.requeued", {
    "app.turn.sweep.reason": found.reason,
  });
  log.warn("turn.sweep.requeued", {
    "app.turn.id": found.turnId,
    "gen_ai.conversation.id": found.conversationId,
    "app.turn.sweep.reason": found.reason,
    "app.turn.sweep.stalled_ms": found.stalledMs,
  });
}
