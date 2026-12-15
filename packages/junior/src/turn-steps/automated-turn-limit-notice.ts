import { and, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { appendAutomatedTurnLimitNotice } from "@/threads/automated-turn-limit";
import { postAutomatedTurnLimitNotice } from "@/chat/slack/automated-turn-limit-notice";
import type { EngineContext } from "@/core/engine-context";
import { juniorThreads, juniorTurns } from "@/db/schema";
import { settledTurnReplies } from "@/delivery/turn-replies";
import { findTurnRequesterSource } from "./requester";
import { inSourceSlackWorkspace } from "./slack-installation";

export async function noticeAutomatedTurnLimit(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackAdapter" | "sql" | "state" | "stores"
  >,
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<void> {
  const [held] = await ctx.executor
    .db()
    .select({
      conversationId: juniorTurns.conversationId,
      endedAt: juniorTurns.endedAt,
    })
    .from(juniorTurns)
    .innerJoin(
      juniorThreads,
      and(
        eq(juniorThreads.conversationId, juniorTurns.conversationId),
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
    conversationId: held.conversationId,
    nowMs: held.endedAt.getTime(),
    turnId,
  });
  const source = await findTurnRequesterSource(ctx, { turnId });
  await inSourceSlackWorkspace(app, source, () =>
    postAutomatedTurnLimitNotice(app, {
      conversationId: held.conversationId,
      notice,
      source,
    }),
  );
}
