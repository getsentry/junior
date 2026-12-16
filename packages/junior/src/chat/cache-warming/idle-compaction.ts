import type { AppContext } from "@/app/context-types";
import { logWarn } from "@/chat/logging";
import { getAgentBackgroundCompactionMarkTokens } from "@/chat/services/context-budget";
import { swapPreparedCompactionOnIdle } from "@/chat/services/context-compaction-swap";
import { compat__withIdleThread } from "./compat__idle-thread";
import type { IdleCompactionChoice, IdleCompactionChoiceResult } from "./model";

type IdleCompactionOutcome =
  | "applied"
  | "deferred"
  | "stopped"
  | "not_ready"
  | "busy"
  | "failed";

interface IdleCompactionInput {
  app: Pick<
    AppContext,
    "config" | "plugins" | "slackUsers" | "sql" | "state" | "stores"
  >;
  conversationId: string;
  modelId: string;
  prefixTokens: number;
  requestOverheadTokens?: number;
  choose: (compactedTokens: number) => IdleCompactionChoiceResult;
}

interface IdleCompactionResult {
  outcome: IdleCompactionOutcome;
  costs?: IdleCompactionChoiceResult["costs"];
}

const CHOICE_OUTCOMES: Record<IdleCompactionChoice, IdleCompactionOutcome> = {
  compact: "applied",
  warm: "deferred",
  stop: "stopped",
};

export function mayCompactOnIdle(
  app: Pick<AppContext, "config">,
  input: {
    modelId: string;
    prefixTokens: number;
  },
): boolean {
  return (
    input.prefixTokens >=
    getAgentBackgroundCompactionMarkTokens(
      input.modelId,
      app.config.bot.contextWindowTokens,
    )
  );
}

export async function compactOnIdle(
  input: IdleCompactionInput,
): Promise<IdleCompactionResult | undefined> {
  const { requestOverheadTokens } = input;
  if (
    !input.app.config.idleCompactionEnabled ||
    requestOverheadTokens === undefined ||
    !mayCompactOnIdle(input.app, input)
  ) {
    return undefined;
  }
  try {
    let chosen: IdleCompactionChoiceResult | undefined;
    const result = await compat__withIdleThread(
      input.app,
      { state: input.app.state, conversationId: input.conversationId },
      (fence, write) =>
        swapPreparedCompactionOnIdle({
          app: input.app,
          beforeReplace: fence,
          write,
          conversationId: input.conversationId,
          modelId: input.modelId,
          contextWindowTokens: input.app.config.bot.contextWindowTokens,
          requestOverheadTokens,
          shouldReplace: (compactedTokens) => {
            chosen = input.choose(compactedTokens);
            return chosen.choice === "compact";
          },
        }),
    );
    if (result === "busy") return { outcome: "busy" };
    if (!chosen) return { outcome: "not_ready" };
    if (chosen.choice === "compact" && !result.compacted) {
      return { outcome: "not_ready", costs: chosen.costs };
    }
    return { outcome: CHOICE_OUTCOMES[chosen.choice], costs: chosen.costs };
  } catch (error) {
    logWarn("cache_warming.idle_compaction.failed", {
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
    return { outcome: "failed" };
  }
}
