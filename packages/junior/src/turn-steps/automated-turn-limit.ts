// The automated-Turn limit of core Turns, as main's
// (`conversations/automated-turn-limit.ts`). Each Turn's end counts in
// the commit that ends it, under the Conversation lock, so every later
// placement, in any worker, sees the hold. The notice follows the Turn's
// replies (`automated-turn-limit-notice.ts`).
import { eq, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { isPersonInput } from "@/conversations/kind-behavior";
import { setAutomatedTurnLimit } from "@/conversations/stop-state";
import { recordFinishedTurnForAutomatedLimit } from "@/chat/services/automated-turn-limit";
import type { EngineContext } from "@/core/engine-context";
import { findWaitingInputs } from "@/core/turn/inbox";
import type { WaitingInput } from "@/core/turn/place";
import { findTurn } from "@/core/turn/state";
import { juniorTurns } from "@/db/schema";
import { findTurnRequesterSource } from "./requester";
import { endedWithModelRun } from "./returned-run";

/**
 * Whether an input ends the hold at the limit, and keeps a Turn that
 * reaches the limit from holding: a person's input or a parent message.
 */
export function endsAutomatedTurnLimit(input: Pick<WaitingInput, "source">) {
  return (
    isPersonInput(input.source.kind) || input.source.kind === "parent_message"
  );
}

/**
 * Counts a Turn's end toward the limit, as main counts each model run that
 * returns, and holds the Conversation's automated input when the Turn
 * reaches it, unless new work already waits. Call it in the commit that
 * ends the Turn.
 */
export async function countTowardAutomatedTurnLimit(
  app: Pick<AppContext, "config" | "sql" | "state">,
  ctx: Pick<EngineContext, "executor">,
  turn: { conversationId: string; turnId: string },
): Promise<void> {
  const ended = await findTurn(ctx, turn.turnId);
  if (!ended || !endedWithModelRun(ended)) {
    return;
  }
  const update = await recordFinishedTurnForAutomatedLimit(app, {
    conversationId: turn.conversationId,
    maxTurns: app.config.bot.maxAutomatedTurns,
    source: await findTurnRequesterSource(ctx, turn),
    windowMs: app.config.bot.automatedTurnWindowMs,
  });
  if (!update?.reached) {
    return;
  }
  const { inputs } = await findWaitingInputs(ctx, turn.conversationId);
  if (inputs.some(endsAutomatedTurnLimit)) {
    return;
  }
  // The hold takes the Turn's stored end, so the notice can tell that this
  // Turn set it.
  await setAutomatedTurnLimit(
    app,
    turn.conversationId,
    sql`(${ctx.executor
      .db()
      .select({ endedAt: juniorTurns.endedAt })
      .from(juniorTurns)
      .where(eq(juniorTurns.id, turn.turnId))})`,
  );
}
