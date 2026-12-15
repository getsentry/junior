import {
  and,
  eq,
  isNull,
  lt,
  notExists,
  notInArray,
  or,
  sql,
} from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { logWarn } from "@/chat/logging";
import type { EngineContext } from "@/core/engine-context";
import { publishDeliveryRetry } from "@/delivery/retry";
import { juniorTurnOutbox, juniorTurns } from "@/db/schema";

const STALE_MS = 5 * 60_000;
const BATCH = 100;

export async function sweepDeliveries(
  ctx: Pick<EngineContext, "executor" | "queue" | "queueSecret" | "tracer">,
): Promise<void> {
  await ctx.tracer.withSpan(
    "delivery.sweep",
    {},
    async (span) => {
      const stalled = await findStalledDeliveries(ctx, {
        staleMs: STALE_MS,
        limit: BATCH,
      });
      for (const delivery of stalled) {
        // oxlint-disable-next-line no-await-in-loop -- The sweep stops at the first failed send, so a down queue fails it once.
        await publishDeliveryRetry(
          ctx,
          {
            conversationId: delivery.conversationId,
            destinationKey: delivery.destinationKey,
          },
          { delayMs: 0 },
        );
        ctx.tracer.countMetric("turn.sweep.requeued", {
          "app.turn.sweep.reason": "delivery_lost",
        });
        logWarn("turn.sweep.requeued", {
          "app.turn.id": delivery.turnId,
          "gen_ai.conversation.id": delivery.conversationId,
          "app.turn.sweep.reason": "delivery_lost",
          "app.turn.sweep.stalled_ms": delivery.stalledMs,
        });
      }
      span.setAttributes({
        "app.turn.sweep.requeued": stalled.length,
        "app.turn.sweep.batch_full": stalled.length === BATCH,
      });
    },
    { newTrace: true },
  );
}

type StalledDelivery = {
  conversationId: string;
  destinationKey: string;
  turnId: string;
  stalledMs: number;
};

async function findStalledDeliveries(
  { executor }: Pick<EngineContext, "executor">,
  { staleMs, limit }: { staleMs: number; limit: number },
): Promise<StalledDelivery[]> {
  const staleBefore = sql`now() - make_interval(secs => ${staleMs / 1000})`;
  const earlier = alias(juniorTurnOutbox, "earlier");
  const rows = await executor
    .db()
    .select({
      conversationId: juniorTurnOutbox.conversationId,
      destinationKey: juniorTurnOutbox.destinationKey,
      turnId: juniorTurnOutbox.turnId,
      updatedAt: juniorTurnOutbox.updatedAt,
    })
    .from(juniorTurnOutbox)
    .innerJoin(juniorTurns, eq(juniorTurns.id, juniorTurnOutbox.turnId))
    .where(
      and(
        eq(juniorTurnOutbox.state, "pending"),
        lt(juniorTurnOutbox.createdAt, staleBefore),
        lt(juniorTurnOutbox.updatedAt, staleBefore),
        or(
          isNull(juniorTurnOutbox.nextAttemptAt),
          lt(juniorTurnOutbox.nextAttemptAt, staleBefore),
        ),
        notInArray(juniorTurns.state, ["queued", "running"]),
        lt(juniorTurns.endedAt, staleBefore),
        notExists(
          executor
            .db()
            .select({ one: sql`1` })
            .from(earlier)
            .where(
              and(
                eq(earlier.conversationId, juniorTurnOutbox.conversationId),
                eq(earlier.destinationKey, juniorTurnOutbox.destinationKey),
                eq(earlier.state, "pending"),
                lt(earlier.eventSeq, juniorTurnOutbox.eventSeq),
              ),
            ),
        ),
      ),
    )
    .limit(limit);
  const nowMs = Date.now();
  return rows.map((row) => ({
    conversationId: row.conversationId,
    destinationKey: row.destinationKey,
    turnId: row.turnId,
    stalledMs: Math.max(0, nowMs - row.updatedAt.getTime()),
  }));
}
