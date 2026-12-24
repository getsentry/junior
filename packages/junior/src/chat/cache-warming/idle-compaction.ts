import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import { logWarn } from "@/chat/logging";
import { getAgentIdleCompactionMarkTokens } from "@/chat/pi/context-budget";
import {
  swapPreparedCompactionOnIdle,
  writeCompactionPlan,
} from "@/chat/compaction/context-compaction-swap";
import { distillationHooks } from "@/chat/compaction/background-compaction";
import { withThreadEventLock } from "@/thread-events/lock";
import type { CompactionWrite } from "@/chat/compaction/context-compaction-plan";
import { findOpenTurns } from "@/core/turn/state";
import type { IdleCompactionChoice, IdleCompactionChoiceResult } from "./model";

type IdleCompactionOutcome =
  | "applied"
  | "deferred"
  | "stopped"
  | "not_ready"
  | "busy"
  | "failed";

interface IdleCompactionInput {
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "plugins" | "coreRegistrations">;
  threadId: string;
  modelId: string;
  prefixTokens: number;
  requestOverheadTokens?: number;
  choose: (compactedTokens: number) => IdleCompactionChoiceResult;
}

interface IdleCompactionResult {
  outcome: IdleCompactionOutcome;
  costs?: IdleCompactionChoiceResult["costs"];
}

class TurnOpenError extends Error {}

const CHOICE_OUTCOMES: Record<IdleCompactionChoice, IdleCompactionOutcome> = {
  compact: "applied",
  warm: "deferred",
  stop: "stopped",
};

export async function mayCompactOnIdle(
  app: Pick<BaseContext, "config"> & Pick<PluginsContext, "coreRegistrations">,
  input: {
    modelId: string;
    prefixTokens: number;
    threadId: string;
  },
): Promise<boolean> {
  return (
    input.prefixTokens >=
      getAgentIdleCompactionMarkTokens(
        input.modelId,
        app.config.bot.contextWindowTokens,
      ) || (await distillationHooks(app)?.optedIn(input.threadId)) === true
  );
}

export async function compactOnIdle(
  input: IdleCompactionInput,
): Promise<IdleCompactionResult | undefined> {
  const { requestOverheadTokens } = input;
  if (
    !input.app.config.idleCompactionEnabled ||
    requestOverheadTokens === undefined ||
    !(await mayCompactOnIdle(input.app, input))
  ) {
    return undefined;
  }
  try {
    let chosen: IdleCompactionChoiceResult | undefined;
    const { sql } = input.app;
    const write: CompactionWrite = (writeApp, threadId, plan) =>
      withThreadEventLock(sql, threadId, async () => {
        const open = await findOpenTurns({ executor: sql }, threadId);
        if (open.length > 0) throw new TurnOpenError();
        return await writeCompactionPlan(writeApp, threadId, plan);
      });
    const result = await swapPreparedCompactionOnIdle({
      app: input.app,
      write,
      threadId: input.threadId,
      modelId: input.modelId,
      contextWindowTokens: input.app.config.bot.contextWindowTokens,
      requestOverheadTokens,
      shouldReplace: (compactedTokens) => {
        chosen = input.choose(compactedTokens);
        return chosen.choice === "compact";
      },
    });
    if (!chosen) return { outcome: "not_ready" };
    if (chosen.choice === "compact" && !result.compacted) {
      return { outcome: "not_ready", costs: chosen.costs };
    }
    return { outcome: CHOICE_OUTCOMES[chosen.choice], costs: chosen.costs };
  } catch (error) {
    if (error instanceof TurnOpenError) return { outcome: "busy" };
    logWarn("cache_warming.idle_compaction.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return { outcome: "failed" };
  }
}
