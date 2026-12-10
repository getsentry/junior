import { loadConfig, type JuniorConfig } from "@/config";

export interface BotModelConfig {
  /** Model that runs every agent Turn. */
  modelId?: string;
  /** Decision model used by the passive reply router. */
  decisionModelId?: string;
  /** Model used for embeddings. */
  embeddingModelId?: string;
  /** Model used for low-cost structured and utility calls. */
  fastModelId?: string;
  /** Model used to rerank plugin retrieval candidates. */
  rerankingModelId?: string;
  /** Model used to review sensitive tool calls. */
  guardianModelId?: string;
  /** Model used to generate images. */
  imageGenerationModelId?: string;
  /** Model used to transcribe audio and video attachments. */
  transcriptionModelId?: string;
  /** Model used to analyze images. */
  visionModelId?: string;
  /** Model used for web search. */
  webSearchModelId?: string;
  /** Model that continues an agent Turn after the main model refuses it. Unset by default. */
  refusalFallbackModelId?: string;
}

export type ChatConfig = JuniorConfig;
export type BotConfig = ChatConfig["bot"];
export type SqlDriver = ChatConfig["sql"]["driver"];

/** Parse all chat configuration from environment variables. */
export function readChatConfig(
  env: NodeJS.ProcessEnv = process.env,
  functionMaxDurationSeconds?: number,
): ChatConfig {
  return loadConfig({ env, options: { functionMaxDurationSeconds } });
}

/** Limits a host can set with `createApp({ limits })`. */
export interface RuntimeLimits {
  /** Largest model context window used for compaction, in tokens. */
  contextWindowTokens?: number;
  /**
   * Levels of child agents that can start their own child agents. The
   * default, 2, lets a child of the root and its children start child
   * agents. 0 lets only the root Conversation start them.
   */
  maxAgentDepth?: number;
  /**
   * Automated Turns in a sliding window before a Conversation holds its
   * automated input until a person writes. It stops runaway loops.
   */
  automatedTurnLimit?: {
    /** Turns allowed in one window. The default is 25. */
    maxTurns?: number;
    /** Window length in ms. The default, 3600000, is one hour. */
    windowMs?: number;
  };
  /** Runs one Event automation can start in a rolling window. */
  eventAutomationRunLimit?: {
    /** Runs allowed in one window. The default is 10. */
    maxRuns?: number;
    /** Window length in ms. The default, 60000, is one minute. */
    windowMs?: number;
  };
  /**
   * How long, in ms, an event waits for more events before it wakes its
   * agent. The default is 30000. 0 wakes it at once.
   */
  eventWaitMs?: number;
  /** Run slices one turn may use. */
  maxSlicesPerTurn?: number;
  /** Tool calls one turn may make. */
  maxToolCallsPerTurn?: number;
  /** Model spend in whole USD one turn may use. */
  maxTurnCostUsd?: number;
  /** Agent turn deadline in ms. The function duration still caps it. */
  turnTimeoutMs?: number;
}
