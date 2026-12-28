import type { BotConfig } from "@/chat/config";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";

const COMPACTION_TRIGGER_RATIO = 0.9;
const CONTEXT_INPUT_LIMIT_RATIO = 0.95;
const COMPACTION_TARGET_RATIO = 0.8;
const BACKGROUND_COMPACTION_MARK_RATIO = 0.85;
const IDLE_COMPACTION_MARK_RATIO = 0.5;
const FALLBACK_CONTEXT_WINDOW_TOKENS = 400_000;

export interface ModelContextBudget {
  contextWindow: number;
}

function positiveInteger(value: number, fallback: number): number {
  return Number.isFinite(value) && value > 0 ? Math.floor(value) : fallback;
}

export function calculateContextCompactionTriggerTokens(
  model: ModelContextBudget,
): number {
  const contextWindow = positiveInteger(
    model.contextWindow,
    FALLBACK_CONTEXT_WINDOW_TOKENS,
  );
  return Math.max(1, Math.floor(contextWindow * COMPACTION_TRIGGER_RATIO));
}

export function calculateContextInputLimitTokens(
  model: ModelContextBudget,
): number {
  const contextWindow = positiveInteger(
    model.contextWindow,
    FALLBACK_CONTEXT_WINDOW_TOKENS,
  );
  return Math.max(1, Math.floor(contextWindow * CONTEXT_INPUT_LIMIT_RATIO));
}

export function calculateContextCompactionTargetTokens(
  triggerTokens: number,
): number {
  return Math.max(1, Math.floor(triggerTokens * COMPACTION_TARGET_RATIO));
}

export function getModelContextBudget(
  modelId: string,
  contextWindowTokens: number,
): ModelContextBudget {
  const model = resolveGatewayModel(modelId);
  const advertisedContextWindow = positiveInteger(
    model.contextWindow,
    FALLBACK_CONTEXT_WINDOW_TOKENS,
  );
  return {
    contextWindow: Math.min(contextWindowTokens, advertisedContextWindow),
  };
}

export function getAgentContextCompactionTriggerTokens(
  modelId: string,
  contextWindowTokens: number,
): number {
  return calculateContextCompactionTriggerTokens(
    getModelContextBudget(modelId, contextWindowTokens),
  );
}

export function getAgentBackgroundCompactionMarkTokens(
  modelId: string,
  contextWindowTokens: number,
): number {
  return Math.max(
    1,
    Math.floor(
      getAgentContextCompactionTriggerTokens(modelId, contextWindowTokens) *
        BACKGROUND_COMPACTION_MARK_RATIO,
    ),
  );
}

export function getAgentIdleCompactionMarkTokens(
  modelId: string,
  contextWindowTokens: number,
): number {
  const { contextWindow } = getModelContextBudget(modelId, contextWindowTokens);
  return Math.max(1, Math.floor(contextWindow * IDLE_COMPACTION_MARK_RATIO));
}

export function getAgentContextInputLimitTokens(
  modelId: string,
  contextWindowTokens: number,
): number {
  return calculateContextInputLimitTokens(
    getModelContextBudget(modelId, contextWindowTokens),
  );
}

export function getThreadContextCompactionTriggerTokens(
  bot: Pick<BotConfig, "contextWindowTokens" | "fastModelId">,
): number {
  return calculateContextCompactionTriggerTokens(
    getModelContextBudget(bot.fastModelId, bot.contextWindowTokens),
  );
}
