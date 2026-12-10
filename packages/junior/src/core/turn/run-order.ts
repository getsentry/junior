// The run order of a Conversation's Turns, as query parts: the order of
// its open Turns, and the Turns that a Turn waits for before it runs.
import { and, asc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurns } from "@/db/schema/turns";

/**
 * Run order of a Conversation's open Turns: the running Turn first, then
 * queued Turns by priority, age and id. claimTurn's `next` rule matches it.
 */
export const runOrder = [
  sql`${juniorTurns.state} = 'running' desc`,
  asc(juniorTurns.priority),
  asc(juniorTurns.createdAt),
  asc(juniorTurns.id),
];

/**
 * Another Turn of the outer Turn's Conversation that runs, or that is queued
 * before it in run order.
 */
export function turnAhead({ executor }: Pick<EngineContext, "executor">) {
  const ahead = alias(juniorTurns, "ahead");
  return executor
    .db()
    .select({ one: sql`1` })
    .from(ahead)
    .where(
      and(
        eq(ahead.conversationId, juniorTurns.conversationId),
        ne(ahead.id, juniorTurns.id),
        or(
          eq(ahead.state, "running"),
          and(
            eq(ahead.state, "queued"),
            sql`(${ahead.priority}, ${ahead.createdAt}, ${ahead.id}) < (${juniorTurns.priority}, ${juniorTurns.createdAt}, ${juniorTurns.id})`,
          ),
        ),
      ),
    );
}

/**
 * Another Turn of the outer Turn's Conversation that ran and ended, and whose
 * Turn-ended work has not finished. The next Turn waits for it, so what that
 * work writes, such as the Turn's replies, comes before the next Turn.
 */
export function endWorkPending({ executor }: Pick<EngineContext, "executor">) {
  const ended = alias(juniorTurns, "ended");
  return executor
    .db()
    .select({ one: sql`1` })
    .from(ended)
    .where(
      and(
        eq(ended.conversationId, juniorTurns.conversationId),
        ne(ended.id, juniorTurns.id),
        isNotNull(ended.startedAt),
        isNotNull(ended.endedAt),
        isNull(ended.endHandledAt),
      ),
    );
}
