// The limit notice of a core Turn whose end set the hold at the
// automated-Turn limit (`automated-turn-limit.ts`). The Turn-ended consumer
// sends it after the Turn's replies, as main posts it after its reply.
import { and, eq } from "drizzle-orm";
import type { AppContext } from "@/app/context-types";
import { appendAutomatedTurnLimitNotice } from "@/chat/conversations/automated-turn-limit";
import { postAutomatedTurnLimitNotice } from "@/chat/slack/automated-turn-limit-notice";
import type { EngineContext } from "@/core/engine-context";
import { juniorConversations, juniorTurns } from "@/db/schema";
import { settledTurnReplies } from "@/delivery/turn-replies";
import { findTurnRequesterSource } from "./requester";
import { inSourceSlackWorkspace } from "./slack-installation";

/**
 * Records and posts the limit notice of a Turn whose end set the hold, once
 * the Turn's replies are sent.
 */
export async function noticeAutomatedTurnLimit(
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackAdapter" | "sql" | "state" | "stores"
  >,
  ctx: Pick<EngineContext, "executor">,
  turnId: string,
): Promise<void> {
  // Both times are stored values, and the hold copied the Turn's end, so
  // they match only for the Turn that set the hold.
  const [held] = await ctx.executor
    .db()
    .select({
      conversationId: juniorTurns.conversationId,
      endedAt: juniorTurns.endedAt,
    })
    .from(juniorTurns)
    .innerJoin(
      juniorConversations,
      and(
        eq(juniorConversations.conversationId, juniorTurns.conversationId),
        eq(juniorConversations.automatedTurnLimitAt, juniorTurns.endedAt),
      ),
    )
    .where(eq(juniorTurns.id, turnId))
    .limit(1);
  if (!held?.endedAt) {
    return;
  }
  // As main, the notice follows the Turn's replies. This throws while one
  // waits on a retry, so the consumer tries again later.
  await settledTurnReplies(ctx, turnId);
  const notice = await appendAutomatedTurnLimitNotice(app, {
    conversationId: held.conversationId,
    maxTurns: app.config.bot.maxConsecutiveAutomatedTurns,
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
