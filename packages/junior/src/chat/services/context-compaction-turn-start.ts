import type { PluginRegistration } from "@sentry/junior-plugin-api";
import { findTurnStartSummary } from "@/chat/plugins/turn-start-summary";
import { loadThreadProjection } from "@/threads/projection";
import { getAgentContextCompactionTriggerTokens } from "./context-budget";
import {
  estimateSourceTokens,
  type ActiveContextCompactionArgs,
} from "./context-compaction";
import type {
  CompactContextResult,
  CompactionWrite,
} from "./context-compaction-plan";
import { applyPreparedSummary } from "./context-compaction-swap";
import { withCompactionSpan } from "./context-compaction-telemetry";

export async function compactWithTurnStartSummary(
  args: ActiveContextCompactionArgs,
  registrations: readonly PluginRegistration[],
  turnId: string,
  write: CompactionWrite,
): Promise<CompactContextResult> {
  const offered = await findTurnStartSummary(args.app, registrations, {
    threadId: args.threadId,
    turnId,
    modelId: args.modelId,
  });
  if (!offered) {
    return { compacted: false };
  }
  return await withCompactionSpan(args.mode, "swap", async () => {
    const [historyVersion, projection] = await Promise.all([
      args.app.stores.events.loadCurrentHistoryVersion(args.threadId),
      loadThreadProjection(args.app, { threadId: args.threadId }),
    ]);
    const historyTokens = estimateSourceTokens(args);
    return await applyPreparedSummary(
      args,
      { markSeq: offered.throughSeq, summary: offered.summary },
      {
        estimatedTokens: historyTokens,
        historyVersion,
        projection,
        reason: "distillation",
        shouldReplace: (replacementTokens) =>
          offered.shouldReplace({ historyTokens, replacementTokens }),
        triggerTokens: getAgentContextCompactionTriggerTokens(
          args.modelId,
          args.contextWindowTokens,
        ),
      },
      write,
    );
  });
}
