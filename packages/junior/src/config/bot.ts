import * as z from "zod";
import { toOptionalTrimmed } from "@/config/optional-string";
import { resolveGatewayModel } from "@/chat/pi/gateway-models";
import {
  parseTurnReasoningLevel,
  TURN_REASONING_LEVELS,
} from "@/chat/reasoning-level";
import { optionCheck, positiveInt, type Env } from "@/config/fields";
import {
  MIN_AGENT_TURN_TIMEOUT_MS,
  resolveMaxTurnTimeoutMs,
} from "@/config/function-duration";

const DEFAULT_AGENT_TURN_TIMEOUT_MS = 12 * 60 * 1000;
const MAX_SLICES_PER_TURN = 100;
export const DEFAULT_EVENT_WAIT_MS = 30_000;
const MAX_TURN_COST_USD = 100;
const MAX_TOOL_CALLS_PER_TURN = 1000;
const MAX_AUTOMATED_TURNS = 25;
const AUTOMATED_TURN_WINDOW_MS = 60 * 60_000;
const MAX_EVENT_AUTOMATION_RUNS = 10;
const EVENT_AUTOMATION_RUN_WINDOW_MS = 60 * 1000;
const DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS = 400_000;
const DEFAULT_ASSISTANT_LOADING_MESSAGES = [
  "Consulting the orb",
  "Bribing the gremlins",
  "Shuffling the papers dramatically",
  "Summoning the right stack trace",
  "Negotiating with the mutex",
  "Poking the internet with a stick",
  "Asking the docs nicely",
  "Searching for the least cursed path",
  "Pretending this was obvious",
  "Waking up the test suite",
  "Untangling the spaghetti carefully",
  "Rattling the command line",
] as const;

const DEFAULT_MODEL_ID = resolveGatewayModel("anthropic/claude-opus-5.5").id;
const DEFAULT_FAST_MODEL_ID = resolveGatewayModel("openai/gpt-6-luna").id;
const DEFAULT_GUARDIAN_MODEL_ID = resolveGatewayModel("openai/gpt-6-luna").id;
const DEFAULT_WEB_SEARCH_MODEL_ID = resolveGatewayModel("openai/gpt-6-luna").id;
const DEFAULT_DECISION_MODEL_ID = "typesafe-ai/jev";
const DEFAULT_EMBEDDING_MODEL_ID = "openai/text-embedding-3-small";
const DEFAULT_RERANKING_MODEL_ID = "voyage/rerank-2.5-lite";
const DEFAULT_IMAGE_GENERATION_MODEL_ID = "openai/gpt-image-2";
const DEFAULT_TRANSCRIPTION_MODEL_ID = "elevenlabs/scribe-v2";
const DEFAULT_VISION_MODEL_ID = resolveGatewayModel("openai/gpt-5.6-sol").id;

function modelId(option: string) {
  return z
    .string()
    .trim()
    .refine((id) => id.length > 0, {
      ...optionCheck(`${option} must not be empty`),
      abort: true,
    });
}
function gatewayModelId(option: string) {
  return modelId(option).refine((id) => Boolean(resolveGatewayModel(id)));
}

function positiveLimit(name: string) {
  return z
    .number()
    .refine(
      (value) => Number.isSafeInteger(value) && value > 0,
      optionCheck(`limits.${name} must be a positive integer`),
    );
}

export const limitsSchema = z.strictObject({
  contextWindowTokens: positiveLimit("contextWindowTokens").optional(),
  maxAgentDepth: z
    .number()
    .refine(
      (value) => Number.isSafeInteger(value) && value >= 0,
      optionCheck("limits.maxAgentDepth must be a non-negative integer"),
    )
    .optional(),
  automatedTurnLimit: z
    .strictObject({
      maxTurns: positiveLimit("automatedTurnLimit.maxTurns").optional(),
      windowMs: positiveLimit("automatedTurnLimit.windowMs").optional(),
    })
    .optional(),
  eventWaitMs: z
    .number()
    .refine(
      (value) => Number.isSafeInteger(value) && value >= 0,
      optionCheck("limits.eventWaitMs must be a non-negative integer"),
    )
    .optional(),
  eventAutomationRunLimit: z
    .strictObject({
      maxRuns: positiveLimit("eventAutomationRunLimit.maxRuns").optional(),
      windowMs: positiveLimit("eventAutomationRunLimit.windowMs").optional(),
    })
    .optional(),
  maxSlicesPerTurn: positiveLimit("maxSlicesPerTurn").optional(),
  maxToolCallsPerTurn: positiveLimit("maxToolCallsPerTurn").optional(),
  maxTurnCostUsd: positiveLimit("maxTurnCostUsd").optional(),
  turnTimeoutMs: positiveLimit("turnTimeoutMs").optional(),
});

export const botSchema = z.strictObject({
  modelId: gatewayModelId("modelId").default(DEFAULT_MODEL_ID),
  fastModelId: gatewayModelId("fastModelId").default(DEFAULT_FAST_MODEL_ID),
  guardianModelId: gatewayModelId("guardianModelId").default(
    DEFAULT_GUARDIAN_MODEL_ID,
  ),
  webSearchModelId: gatewayModelId("webSearchModelId").default(
    DEFAULT_WEB_SEARCH_MODEL_ID,
  ),
  refusalFallbackModelId: gatewayModelId("refusalFallbackModelId").optional(),
  visionModelId: gatewayModelId("visionModelId")
    .nullable()
    .default(DEFAULT_VISION_MODEL_ID),
  decisionModelId: modelId("decisionModelId").default(
    DEFAULT_DECISION_MODEL_ID,
  ),
  embeddingModelId: modelId("embeddingModelId").default(
    DEFAULT_EMBEDDING_MODEL_ID,
  ),
  rerankingModelId: modelId("rerankingModelId").default(
    DEFAULT_RERANKING_MODEL_ID,
  ),
  imageGenerationModelId: modelId("imageGenerationModelId").default(
    DEFAULT_IMAGE_GENERATION_MODEL_ID,
  ),
  transcriptionModelId: modelId("transcriptionModelId").default(
    DEFAULT_TRANSCRIPTION_MODEL_ID,
  ),
  name: z
    .string()
    .trim()
    .refine((name) => name.length > 0, optionCheck("botName must not be empty"))
    .default("junior"),
  slackUserName: z
    .string()
    .trim()
    .refine(
      (name) => name.length > 0,
      optionCheck("botSlackName must not be empty"),
    )
    .optional(),
  contextWindowTokens: positiveInt.default(DEFAULT_MODEL_CONTEXT_WINDOW_TOKENS),
  reasoningLevel: z.enum(TURN_REASONING_LEVELS).default("high"),
  loadingMessages: z
    .array(z.string())
    .default(() => [...DEFAULT_ASSISTANT_LOADING_MESSAGES]),
  maxAgentDepth: z.number().int().nonnegative().default(2),
  maxSlicesPerTurn: positiveInt.default(MAX_SLICES_PER_TURN),
  maxToolCallsPerTurn: positiveInt.default(MAX_TOOL_CALLS_PER_TURN),
  maxTurnCostUsd: positiveInt.default(MAX_TURN_COST_USD),
  automatedTurnLimit: z
    .strictObject({
      maxTurns: positiveInt.default(MAX_AUTOMATED_TURNS),
      windowMs: positiveInt.default(AUTOMATED_TURN_WINDOW_MS),
    })
    .prefault({}),
  maxEventAutomationRuns: positiveInt.default(MAX_EVENT_AUTOMATION_RUNS),
  eventAutomationRunWindowMs: positiveInt.default(
    EVENT_AUTOMATION_RUN_WINDOW_MS,
  ),
  eventWaitMs: z.number().int().nonnegative().default(DEFAULT_EVENT_WAIT_MS),
  turnTimeoutMs: z.number().int().optional(),
});

export const botEnvNames: Record<string, string> = {
  "bot.modelId": "AI_MODEL",
  "bot.fastModelId": "AI_FAST_MODEL",
  "bot.guardianModelId": "AI_GUARDIAN_MODEL",
  "bot.webSearchModelId": "AI_WEB_SEARCH_MODEL",
  "bot.refusalFallbackModelId": "AI_REFUSAL_FALLBACK_MODEL",
  "bot.visionModelId": "AI_VISION_MODEL",
  "bot.decisionModelId": "AI_DECISION_MODEL",
  "bot.embeddingModelId": "AI_EMBEDDING_MODEL",
  "bot.rerankingModelId": "AI_RERANKING_MODEL",
  "bot.imageGenerationModelId": "AI_IMAGE_MODEL",
  "bot.transcriptionModelId": "AI_TRANSCRIPTION_MODEL",
  "bot.name": "JUNIOR_BOT_NAME",
  "bot.slackUserName": "JUNIOR_BOT_SLACK_NAME",
  "bot.contextWindowTokens": "AI_MODEL_CONTEXT_WINDOW_TOKENS",
  "bot.reasoningLevel": "AI_REASONING_LEVEL",
  "bot.loadingMessages": "JUNIOR_LOADING_MESSAGES",
  "bot.turnTimeoutMs": "AGENT_TURN_TIMEOUT_MS",
};

function parseLoadingMessages(rawValue: string | undefined) {
  const trimmed = rawValue?.trim();
  if (!trimmed) {
    return undefined;
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    throw new Error("JUNIOR_LOADING_MESSAGES must be a JSON array of strings");
  }

  if (!Array.isArray(parsed)) {
    throw new Error("JUNIOR_LOADING_MESSAGES must be a JSON array of strings");
  }

  return parsed.map((value, index) => {
    if (typeof value !== "string") {
      throw new Error(`JUNIOR_LOADING_MESSAGES[${index}] must be a string`);
    }
    return value.trim();
  });
}

function parseOptionalPositiveInteger(
  envName: string,
  rawValue: string | undefined,
): number | undefined {
  const trimmed = toOptionalTrimmed(rawValue);
  if (trimmed === undefined) {
    return undefined;
  }

  const value = Number.parseInt(trimmed, 10);
  if (!Number.isSafeInteger(value) || value <= 0 || String(value) !== trimmed) {
    throw new Error(`${envName} must be a positive integer`);
  }
  return value;
}

function parseTurnTimeoutMs(rawValue: string | undefined): number | undefined {
  const value = Number.parseInt(rawValue ?? "", 10);
  return Number.isNaN(value) ? undefined : value;
}

function parseVisionModelId(rawValue: string | undefined) {
  if (rawValue === undefined) {
    return undefined;
  }
  return toOptionalTrimmed(rawValue) ?? null;
}

export function readBotEnv(env: Env) {
  const reasoningLevel = toOptionalTrimmed(env["AI_REASONING_LEVEL"]);
  return {
    modelId: toOptionalTrimmed(env["AI_MODEL"]),
    fastModelId: toOptionalTrimmed(env["AI_FAST_MODEL"] ?? env["AI_MODEL"]),
    guardianModelId: toOptionalTrimmed(env["AI_GUARDIAN_MODEL"]),
    webSearchModelId: toOptionalTrimmed(env["AI_WEB_SEARCH_MODEL"]),
    refusalFallbackModelId: toOptionalTrimmed(env["AI_REFUSAL_FALLBACK_MODEL"]),
    visionModelId: parseVisionModelId(env["AI_VISION_MODEL"]),
    decisionModelId: toOptionalTrimmed(env["AI_DECISION_MODEL"]),
    embeddingModelId: toOptionalTrimmed(env["AI_EMBEDDING_MODEL"]),
    rerankingModelId: toOptionalTrimmed(env["AI_RERANKING_MODEL"]),
    imageGenerationModelId: toOptionalTrimmed(env["AI_IMAGE_MODEL"]),
    transcriptionModelId: toOptionalTrimmed(env["AI_TRANSCRIPTION_MODEL"]),
    name: toOptionalTrimmed(env["JUNIOR_BOT_NAME"]),
    slackUserName: toOptionalTrimmed(env["JUNIOR_BOT_SLACK_NAME"]),
    contextWindowTokens: parseOptionalPositiveInteger(
      "AI_MODEL_CONTEXT_WINDOW_TOKENS",
      env["AI_MODEL_CONTEXT_WINDOW_TOKENS"],
    ),
    reasoningLevel:
      reasoningLevel === undefined
        ? undefined
        : parseTurnReasoningLevel(reasoningLevel),
    loadingMessages: parseLoadingMessages(env["JUNIOR_LOADING_MESSAGES"]),
    turnTimeoutMs: parseTurnTimeoutMs(env["AGENT_TURN_TIMEOUT_MS"]),
  };
}

export function deriveBot(
  bot: z.output<typeof botSchema>,
  limits: z.output<typeof limitsSchema>,
  functionMaxDurationSeconds: number,
) {
  const maxTurnTimeoutMs = resolveMaxTurnTimeoutMs(functionMaxDurationSeconds);
  return {
    ...bot,
    slackUserName: bot.slackUserName ?? bot.name,
    contextWindowTokens: limits.contextWindowTokens ?? bot.contextWindowTokens,
    maxAgentDepth: limits.maxAgentDepth ?? bot.maxAgentDepth,
    automatedTurnLimit: {
      maxTurns:
        limits.automatedTurnLimit?.maxTurns ?? bot.automatedTurnLimit.maxTurns,
      windowMs:
        limits.automatedTurnLimit?.windowMs ?? bot.automatedTurnLimit.windowMs,
    },
    maxEventAutomationRuns:
      limits.eventAutomationRunLimit?.maxRuns ?? bot.maxEventAutomationRuns,
    eventAutomationRunWindowMs:
      limits.eventAutomationRunLimit?.windowMs ??
      bot.eventAutomationRunWindowMs,
    eventWaitMs: limits.eventWaitMs ?? bot.eventWaitMs,
    maxSlicesPerTurn: limits.maxSlicesPerTurn ?? bot.maxSlicesPerTurn,
    maxToolCallsPerTurn: limits.maxToolCallsPerTurn ?? bot.maxToolCallsPerTurn,
    maxTurnCostUsd: limits.maxTurnCostUsd ?? bot.maxTurnCostUsd,
    turnTimeoutMs:
      limits.turnTimeoutMs === undefined
        ? Math.max(
            MIN_AGENT_TURN_TIMEOUT_MS,
            Math.min(
              bot.turnTimeoutMs ?? DEFAULT_AGENT_TURN_TIMEOUT_MS,
              maxTurnTimeoutMs,
            ),
          )
        : Math.min(limits.turnTimeoutMs, maxTurnTimeoutMs),
    visionModelId: bot.visionModelId ?? undefined,
  };
}
