// The automated-Turn limit of core Turns, as main's
// (`chat/conversations/automated-turn-limit.ts`). Each Turn's end counts
// before the loop places the next input, so placement sees the hold. The
// notice follows the Turn's replies (`automated-turn-limit-notice.ts`).
import { eq, sql } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { isPersonInput } from "@/chat/conversations/kind-behavior";
import { setAutomatedTurnLimit } from "@/chat/conversations/stop-state";
import { recordFinishedTurnForAutomatedLimit } from "@/chat/services/automated-turn-limit";
import type { EngineContext } from "@/core/engine-context";
import type { TurnEndReport } from "@/core/turn/end-report";
import { findWaitingInputs } from "@/core/turn/inbox";
import type { WaitingInput } from "@/core/turn/place";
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
 * reaches it, unless new work already waits.
 */
export async function countTowardAutomatedTurnLimit(
  app: Pick<AppContext, "config" | "sql" | "state">,
  ctx: Pick<EngineContext, "executor">,
  report: TurnEndReport,
): Promise<void> {
  if (
    !endedWithModelRun({
      state: report.outcome,
      failureCode: report.failureCode,
      failureReason: report.failureReason,
    })
  ) {
    return;
  }
  const update = await recordFinishedTurnForAutomatedLimit(app, {
    conversationId: report.conversationId,
    maxTurns: app.config.bot.maxConsecutiveAutomatedTurns,
    source: await findTurnRequesterSource(ctx, report),
  });
  if (!update?.reached) {
    return;
  }
  const { inputs } = await findWaitingInputs(ctx, report.conversationId);
  if (inputs.some(endsAutomatedTurnLimit)) {
    return;
  }
  // The hold takes the Turn's stored end, so the notice can tell that this
  // Turn set it.
  await setAutomatedTurnLimit(
    app,
    report.conversationId,
    sql`(${ctx.executor
      .db()
      .select({ endedAt: juniorTurns.endedAt })
      .from(juniorTurns)
      .where(eq(juniorTurns.id, report.turnId))})`,
  );
}
