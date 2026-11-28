import { getAppContext } from "@/app/context";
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
  /** Automated turns in a row before Junior stops answering automation. */
  maxConsecutiveAutomatedTurns?: number;
  /** Runs one Event automation can start in a rolling window. */
  eventAutomationRunLimit?: {
    /** Runs allowed in one window. The default is 10. */
    maxRuns?: number;
    /** Window length in ms. The default, 60000, is one minute. */
    windowMs?: number;
  };
  /** Run slices one turn may use. */
  maxSlicesPerTurn?: number;
  /** Tool calls one turn may make. */
  maxToolCallsPerTurn?: number;
  /** Model spend in whole USD one turn may use. */
  maxTurnCostUsd?: number;
  /** Agent turn deadline in ms. The function duration still caps it. */
  turnTimeoutMs?: number;
}

/** Return the config of the app context that the composition root installed. */
export function getChatConfig(): ChatConfig {
  return getAppContext().config;
}

// The Proxy traps below all read the bot settings of the installed config.
function currentBot(): BotConfig {
  return getChatConfig().bot;
}

function isBotConfigKey(
  bot: BotConfig,
  key: string | symbol,
): key is keyof BotConfig {
  return Object.hasOwn(bot, key);
}

/**
 * Bot settings of the current config. Readers keep this object, so it
 * forwards every read and write to `getChatConfig().bot`.
 *
 * Temporary: callers read `botConfig` as a plain property, so reading the
 * installed context needs a read trap. Remove this Proxy once config is
 * passed in explicitly.
 */
export const botConfig: BotConfig = new Proxy({} as BotConfig, {
  defineProperty: (_, key, descriptor) =>
    Reflect.defineProperty(currentBot(), key, descriptor),
  deleteProperty: (_, key) => Reflect.deleteProperty(currentBot(), key),
  get: (_, key) => {
    const bot = currentBot();
    return isBotConfigKey(bot, key) ? bot[key] : undefined;
  },
  getOwnPropertyDescriptor: (_, key) =>
    Reflect.getOwnPropertyDescriptor(currentBot(), key),
  has: (_, key) => Reflect.has(currentBot(), key),
  ownKeys: () => Reflect.ownKeys(currentBot()),
  set: (_, key, value) => Reflect.set(currentBot(), key, value),
});

export function getSlackBotToken(): string | undefined {
  return getChatConfig().slack.botToken;
}

export function getSlackSigningSecret(): string | undefined {
  return getChatConfig().slack.signingSecret;
}

export function getSlackClientId(): string | undefined {
  return getChatConfig().slack.clientId;
}

export function getSlackClientSecret(): string | undefined {
  return getChatConfig().slack.clientSecret;
}

// ---------------------------------------------------------------------------
// Runtime metadata
// ---------------------------------------------------------------------------

export interface RuntimeMetadata {
  version?: string | undefined;
}

/** Return runtime metadata (version from deploy environment). */
export function getRuntimeMetadata(): RuntimeMetadata {
  return {
    version: getChatConfig().deployment.commitSha,
  };
}

export interface SlackReactionConfig {
  completedReactionEmoji: string;
  processingReactionEmoji: string;
}

/** Return the current Slack reaction emoji config. */
export function getSlackReactionConfig(): SlackReactionConfig {
  return {
    completedReactionEmoji: getChatConfig().slack.completedReactionEmoji,
    processingReactionEmoji: getChatConfig().slack.processingReactionEmoji,
  };
}
