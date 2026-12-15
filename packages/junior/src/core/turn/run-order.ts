import { and, asc, eq, isNotNull, isNull, ne, or, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import type { EngineContext } from "@/core/engine-context";
import { juniorTurns } from "@/db/schema/turns";

export const runOrder = [
  sql`${juniorTurns.state} = 'running' desc`,
  asc(juniorTurns.priority),
  asc(juniorTurns.createdAt),
  asc(juniorTurns.id),
];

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
