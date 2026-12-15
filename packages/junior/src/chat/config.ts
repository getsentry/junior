import { loadConfig, type JuniorConfig } from "@/config";

export interface BotModelConfig {
  modelId?: string;
  decisionModelId?: string;
  embeddingModelId?: string;
  fastModelId?: string;
  rerankingModelId?: string;
  guardianModelId?: string;
  imageGenerationModelId?: string;
  transcriptionModelId?: string;
  visionModelId?: string;
  webSearchModelId?: string;
  refusalFallbackModelId?: string;
}

export type ChatConfig = JuniorConfig;
export type BotConfig = ChatConfig["bot"];
export type SqlDriver = ChatConfig["sql"]["driver"];

export function readChatConfig(
  env: NodeJS.ProcessEnv = process.env,
  functionMaxDurationSeconds?: number,
): ChatConfig {
  return loadConfig({ env, options: { functionMaxDurationSeconds } });
}

export interface RuntimeLimits {
  contextWindowTokens?: number;
  maxAgentDepth?: number;
  automatedTurnLimit?: {
    maxTurns?: number;
    windowMs?: number;
  };
  eventAutomationRunLimit?: {
    maxRuns?: number;
    windowMs?: number;
  };
  eventWaitMs?: number;
  maxSlicesPerTurn?: number;
  maxToolCallsPerTurn?: number;
  maxTurnCostUsd?: number;
  turnTimeoutMs?: number;
}
