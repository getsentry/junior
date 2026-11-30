// The last resort for Turns and inputs that no wake will reach. Every change
// writes first and publishes its wake after, so a crash between the two
// leaves the work waiting forever. The sweep wakes its Conversation again,
// once. A wake sent with nothing to do claims nothing, so a false find costs
// one message. Each find is a warning: a publish or a redelivery is failing.
import { logWarn } from "@/chat/logging";
import type { EngineContext } from "@/core/engine-context";
import { countMetric, withSpan } from "@/core/telemetry";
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
 * and of inputs that no placement will reach, and ends expired waits.
 */
export async function sweepTurns(
  ctx: Pick<
    EngineContext,
    "executor" | "queue" | "reportTurnEnded" | "queueSecret"
  >,
): Promise<void> {
  await withSpan(
    "turn.sweep",
    {},
    async (span) => {
      const options = { staleMs: STALE_MS, limit: BATCH };
      const [turns, unplaced, expired] = await Promise.all([
        findStalledTurns(ctx, options),
        findUnplacedConversations(ctx, options),
        findExpiredWaits(ctx, { limit: BATCH }),
      ]);
      // A wait too long for a queue delay ends here. The heartbeat runs the
      // sweep each minute.
      let ended = 0;
      for (const conversationId of expired) {
        // oxlint-disable-next-line no-await-in-loop -- Each takes its Conversation's lock, one at a time.
        ended += (await expireWaits(ctx, conversationId)).length;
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
        reportRequeued(found);
      }
      span.setAttributes({
        "app.turn.sweep.requeued": byConversation.size,
        "app.turn.sweep.wait_expired": ended,
        "app.turn.sweep.batch_full":
          turns.length === BATCH ||
          unplaced.length === BATCH ||
          expired.length === BATCH,
      });
    },
    { newTrace: true },
  );
}

function reportRequeued(found: Stalled): void {
  countMetric("turn.sweep.requeued", {
    "app.turn.sweep.reason": found.reason,
  });
  logWarn("turn.sweep.requeued", {
    "app.turn.id": found.turnId,
    "gen_ai.conversation.id": found.conversationId,
    "app.turn.sweep.reason": found.reason,
    "app.turn.sweep.stalled_ms": found.stalledMs,
  });
}
