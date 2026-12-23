import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { CoreHooksContext } from "@/chat/core-hooks/core-registration";
import { and, eq } from "drizzle-orm";
import { appendAutomatedTurnLimitNotice } from "@/threads/automated-turn-limit";
import type { EngineContext } from "@/core/engine-context";
import { juniorThreads, juniorTurns } from "@/db/schema";
import { settledTurnReplies } from "@/delivery/turn-replies";
import { findTurnRequesterSource } from "@/turn-records/requester";
import { runTurnHooks } from "@/chat/core-hooks/turn-hooks";

export async function noticeAutomatedTurnLimit(
  app: Pick<BaseContext, "config" | "sql"> &
    Pick<ThreadsContext, "stores"> &
    CoreHooksContext,
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<void> {
  const [held] = await ctx.executor
    .db()
    .select({
      threadId: juniorTurns.threadId,
      endedAt: juniorTurns.endedAt,
    })
    .from(juniorTurns)
    .innerJoin(
      juniorThreads,
      and(
        eq(juniorThreads.threadId, juniorTurns.threadId),
        eq(juniorThreads.automatedTurnLimitAt, juniorTurns.endedAt),
      ),
    )
    .where(eq(juniorTurns.id, turnId))
    .limit(1);
  if (!held?.endedAt) {
    return;
  }
  await settledTurnReplies(ctx, turnId);
  const notice = await appendAutomatedTurnLimitNotice(app, {
    threadId: held.threadId,
    nowMs: held.endedAt.getTime(),
    turnId,
  });
  const source = await findTurnRequesterSource(ctx, { turnId });
  await runTurnHooks(app, (hooks) =>
    hooks.limitReached?.({ threadId: held.threadId, notice, source }),
  );
}
