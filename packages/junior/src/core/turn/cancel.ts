import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import type { EngineContext } from "@/core/engine-context";
import { runOrder } from "@/core/turn/run-order";
import { endTurns, LEASE_ENDED, type Turn } from "@/core/turn/state";
import { juniorTurns } from "@/db/schema/turns";

export async function findStoppableTurns(
  { executor }: Pick<EngineContext, "executor">,
  conversationId: string,
): Promise<Turn[]> {
  return await executor
    .db()
    .select({ turnId: juniorTurns.id, state: juniorTurns.state })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.conversationId, conversationId),
        inArray(juniorTurns.state, ["queued", "running", "waiting"]),
      ),
    )
    .orderBy(...runOrder);
}

export async function cancelTurns(
  { executor }: Pick<EngineContext, "executor">,
  turnIds: readonly string[],
  handedBack: readonly string[],
): Promise<void> {
  if (turnIds.length === 0) {
    return;
  }
  await endTurns(
    { executor },
    inArray(juniorTurns.id, [...turnIds]),
    { state: "cancelled" },
    {
      leaseEpoch: sql`${juniorTurns.leaseEpoch} + 1`,
      ...LEASE_ENDED,
      waitReasons: null,
      waitUntil: null,
      waitKind: null,
    },
    handedBack,
  );
}

export async function isStopCancelled(
  { executor }: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<boolean> {
  const [turn] = await executor
    .db()
    .select({ id: juniorTurns.id })
    .from(juniorTurns)
    .where(
      and(
        eq(juniorTurns.id, turnId),
        eq(juniorTurns.state, "cancelled"),
        isNull(juniorTurns.endReason),
      ),
    );
  return turn !== undefined;
}
