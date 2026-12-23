import type { ThreadsContext } from "@/threads/context";
import type { GatewayProvidersContext } from "@/chat/gateway-providers/context";
import type { BaseContext } from "@/base-context";
import type {
  Api,
  AssistantMessage,
  CacheRetention,
  Context,
  Model,
  ThinkingLevel,
} from "@earendil-works/pi-ai/compat";
import { completeText } from "@/chat/core-model";
import { captureMessage, metrics } from "@/chat/sentry";
import { getStateValues } from "@/chat/state/adapter";
import { loadModelSession } from "@/core/history/base";
import { CACHE_TTL_MS, providerCacheTtlMs } from "@/chat/pi/prompt-cache-ttl";
import {
  MINUTE_MS,
  WARMUP_MARGIN_MS,
  warmupFailureCountsAsMiss,
} from "./model";

export const KEY_PREFIX = "junior:cache_warming";
export const CACHE_RETENTION: CacheRetention = "short";
const REFRESHED_READ_FRACTION = 0.9;
const BREAKER_OUTCOMES_MAX = 20;
const BREAKER_MAX_MISSES = 10;
const BREAKER_OUTCOMES_TTL_MS = 6 * 60 * MINUTE_MS;
const BREAKER_OPEN_TTL_MS = 30 * MINUTE_MS;

const breakerOutcomesKey = (provider: string) =>
  `${KEY_PREFIX}:breaker:${provider}:outcomes`;
const breakerOpenKey = (provider: string) =>
  `${KEY_PREFIX}:breaker:${provider}:open`;
const providerOf = (modelId: string) => modelId.split("/")[0] ?? "";
const countBreakerEvent = (provider: string, event: "opened" | "closed") =>
  metrics.count("cache_warming.breaker", 1, {
    attributes: {
      "app.cache_warming.breaker_event": event,
      "app.cache_warming.provider": provider,
    },
  });

export interface ModelRequest {
  model: Model<Api>;
  context: Context;
  reasoning?: ThinkingLevel;
  cacheRetention?: CacheRetention;
  startedAtMs: number;
}

export async function connectedState(app: Pick<BaseContext, "state">) {
  const state = app.state;
  await state.connect();
  return state;
}

export type ConnectedState = Awaited<ReturnType<typeof connectedState>>;

export function supportsWarming(request: ModelRequest): boolean {
  const { model, reasoning } = request;
  const budgetThinking =
    reasoning !== undefined &&
    model.api === "anthropic-messages" &&
    (model as Model<"anthropic-messages">).compat?.forceAdaptiveThinking !==
      true;
  return (
    CACHE_TTL_MS[providerOf(model.id)] !== undefined &&
    model.cost.cacheRead > 0 &&
    model.cost.cacheWrite > model.cost.cacheRead &&
    !budgetThinking &&
    request.cacheRetention === CACHE_RETENTION
  );
}

export function cacheTtlMs(request: ModelRequest): number | undefined {
  return supportsWarming(request)
    ? providerCacheTtlMs(request.model.id)
    : undefined;
}

export function cachedPrefixTokens(message: AssistantMessage): number {
  return message.usage.cacheRead + message.usage.cacheWrite;
}

export function warmupTiming(
  requestStartedAtMs: number,
  ttlMs: number,
): { cacheExpiresAtMs: number; delayMs: number } {
  const cacheExpiresAtMs = requestStartedAtMs + ttlMs;
  return {
    cacheExpiresAtMs,
    delayMs: cacheExpiresAtMs - WARMUP_MARGIN_MS - Date.now(),
  };
}

const LATE_WARMUP_MS = 10_000;

export function warmupTooLate(cacheExpiresAtMs: number): boolean {
  return Date.now() + LATE_WARMUP_MS >= cacheExpiresAtMs;
}

export async function breakerOpen(
  state: ConnectedState,
  modelId: string,
): Promise<boolean> {
  return (
    (await state.get<boolean>(breakerOpenKey(providerOf(modelId)))) === true
  );
}

export async function breakerStates(
  state: ConnectedState,
  modelIds: readonly string[],
): Promise<Array<{ provider: string; open: boolean }>> {
  const providers = new Set(
    modelIds
      .map(providerOf)
      .filter((provider) => Object.hasOwn(CACHE_TTL_MS, provider)),
  );
  const warmed = [...providers];
  const open = await getStateValues(state, warmed.map(breakerOpenKey));
  return warmed.map((provider, index) => ({
    provider,
    open: open[index] === true,
  }));
}

export async function closeBreaker(
  state: ConnectedState,
  provider: string,
): Promise<boolean> {
  if (!Object.hasOwn(CACHE_TTL_MS, provider)) return false;
  const open = (await state.get<boolean>(breakerOpenKey(provider))) === true;
  await state.delete(breakerOutcomesKey(provider));
  await state.delete(breakerOpenKey(provider));
  if (open) countBreakerEvent(provider, "closed");
  return true;
}

async function countOutcome(
  state: ConnectedState,
  modelId: string,
  miss: boolean,
): Promise<void> {
  const provider = providerOf(modelId);
  if (await breakerOpen(state, modelId)) return;
  await state.appendToList(breakerOutcomesKey(provider), miss ? 1 : 0, {
    maxLength: BREAKER_OUTCOMES_MAX,
    ttlMs: BREAKER_OUTCOMES_TTL_MS,
  });
  if (!miss) return;
  const outcomes = await state.getList<number>(breakerOutcomesKey(provider));
  const misses = outcomes.filter((outcome) => outcome === 1).length;
  if (
    misses >= BREAKER_MAX_MISSES &&
    (await state.setIfNotExists(
      breakerOpenKey(provider),
      true,
      BREAKER_OPEN_TTL_MS,
    ))
  ) {
    await state.delete(breakerOutcomesKey(provider));
    countBreakerEvent(provider, "opened");
    captureMessage("Cache warming stopped: too many warmups missed the cache", {
      level: "error",
      fingerprint: ["cache_warming.breaker.opened", provider],
      tags: { "gen_ai.request.model": modelId },
      extra: {
        "app.cache_warming.misses": misses,
        "app.cache_warming.outcomes": outcomes.length,
      },
    });
  }
}

export async function sendWarmup(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    GatewayProvidersContext,
  state: ConnectedState,
  params: {
    threadId: string;
    modelId: string;
    context: Context;
    reasoning?: ThinkingLevel;
    prefixTokens: number;
  },
): Promise<{
  refreshed: boolean;
  costUsd: number;
  attributes: Record<string, unknown>;
}> {
  const { threadId, modelId, context, prefixTokens } = params;
  const { message: result } = await completeText(app, {
    modelId,
    system: context.systemPrompt,
    messages: context.messages,
    ...(context.tools ? { tools: context.tools } : undefined),
    ...(params.reasoning ? { thinkingLevel: params.reasoning } : undefined),
    cacheRetention: CACHE_RETENTION,
    maxTokens: 1,
    messageAttributeMode: "metadata",
    metadata: { threadId },
    operation: "cache_warmup",
    cost: { threadId },
    sessionId: await loadModelSession(app.sql, threadId),
  }).catch(async (error: unknown) => {
    if (warmupFailureCountsAsMiss(error)) {
      await countOutcome(state, modelId, true);
    }
    throw error;
  });
  const attributes = {
    "app.cost.total_usd": result.usage.cost.total,
    "gen_ai.usage.cache_read.input_tokens": result.usage.cacheRead,
    "gen_ai.usage.cache_creation.input_tokens": result.usage.cacheWrite,
  };
  const refreshed =
    result.usage.cacheRead >= prefixTokens * REFRESHED_READ_FRACTION;
  if (!refreshed) {
    captureMessage("Cache warmup missed the cache", {
      level: "warning",
      fingerprint: ["cache_warming.warmup.missed", modelId],
      tags: { "gen_ai.request.model": modelId },
      extra: {
        "app.cache_warming.read_fraction":
          result.usage.cacheRead / prefixTokens,
      },
    });
  }
  await countOutcome(state, modelId, !refreshed);
  return { refreshed, costUsd: result.usage.cost.total, attributes };
}
