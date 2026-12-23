import { eq, sql } from "drizzle-orm";
import type { BaseContext } from "@/base-context";
import { isPersonInput } from "@/threads/kind-behavior";
import { setAutomatedTurnLimit } from "@/threads/stop-state";
import { recordFinishedTurnForAutomatedLimit } from "@/turn-steps/automated-turn-count";
import type { EngineContext } from "@/core/engine-context";
import { findWaitingInputs } from "@/core/turn/inbox";
import type { WaitingInput } from "@/core/turn/place";
import { findTurn } from "@/core/turn/state";
import { juniorTurns } from "@/db/schema";
import { findTurnRequesterSource } from "@/turn-records/requester";
import { endedWithModelRun } from "./returned-run";

export function endsAutomatedTurnLimit(input: Pick<WaitingInput, "source">) {
  return (
    isPersonInput(input.source.kind) || input.source.kind === "parent_message"
  );
}

export async function countTowardAutomatedTurnLimit(
  app: Pick<BaseContext, "config" | "sql" | "state">,
  ctx: Pick<EngineContext, "executor">,
  turn: { threadId: string; turnId: string },
): Promise<void> {
  const ended = await findTurn(ctx, turn.turnId);
  if (!ended || !endedWithModelRun(ended)) {
    return;
  }
  const update = await recordFinishedTurnForAutomatedLimit(app, {
    threadId: turn.threadId,
    source: await findTurnRequesterSource(ctx, turn),
  });
  if (!update?.reached) {
    return;
  }
  const { inputs } = await findWaitingInputs(ctx, turn.threadId);
  if (inputs.some(endsAutomatedTurnLimit)) {
    return;
  }
  await setAutomatedTurnLimit(
    app,
    turn.threadId,
    sql`(${ctx.executor
      .db()
      .select({ endedAt: juniorTurns.endedAt })
      .from(juniorTurns)
      .where(eq(juniorTurns.id, turn.turnId))})`,
  );
}
