import { replaceThreadMetrics } from "@/threads/metrics";
import { withThreadMutationLock } from "@/threads/sql/store";
import type { EngineContext } from "@/core/engine-context";
import { loadTurnAgentHistory } from "@/core/history/read";
import { findTurnActor } from "@/core/turn/inbox";
import { findTurn } from "@/core/turn/state";
import { addAgentTurnUsage, type AgentTurnUsage } from "@/usage";
import { turnUsage } from "@/turn-steps/usage";

const FAILED_REQUEST_USAGE: AgentTurnUsage = {
  inputTokens: 0,
  outputTokens: 0,
  cachedInputTokens: 0,
  cacheCreationTokens: 0,
  cost: { total: 0 },
};

export async function recordTurnMetrics(
  ctx: Pick<EngineContext, "executor">,
  message: { conversationId: string; turnId: string },
): Promise<void> {
  const turn = await findTurn(ctx, message.turnId);
  if (!turn?.startedAt || !turn.endedAt) {
    return;
  }
  const [history, actorIdentityId] = await Promise.all([
    loadTurnAgentHistory(ctx, message.turnId),
    findTurnActor(ctx, message.turnId),
  ]);
  const spent = await turnUsage(ctx, message.turnId, history);
  const usage =
    turn.failureCode === "model_failed"
      ? addAgentTurnUsage(FAILED_REQUEST_USAGE, spent)
      : spent;
  const { startedAt, endedAt } = turn;
  await withThreadMutationLock(ctx.executor, message.conversationId, () =>
    replaceThreadMetrics(ctx.executor, {
      actorIdentityId,
      conversationId: message.conversationId,
      runId: message.turnId,
      occurredAtMs: startedAt.getTime(),
      updatedAtMs: endedAt.getTime(),
      durationMs:
        turn.activeMs > 0
          ? turn.activeMs
          : endedAt.getTime() - startedAt.getTime(),
      usage,
    }),
  );
}
