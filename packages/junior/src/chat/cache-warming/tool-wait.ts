import type { AppContext } from "@/app/context-types";
import { providerCacheTtlMs } from "@/chat/pi/prompt-cache-ttl";
import type { AssistantMessage } from "@earendil-works/pi-ai/compat";
import * as z from "zod";
import {
  compat__turnEngineSchema,
  type TurnEngine,
} from "@/chat/configuration/compat__turn-engine";
import { logInfo, logWarn, setSpanStatus, withSpan } from "@/chat/logging";
import {
  decideWarmup,
  IDLE_HORIZON_MS,
  MIN_WARMUP_PREFIX_TOKENS,
  MINUTE_MS,
  NO_REPLY_GAP_MS,
} from "./model";
import {
  breakerOpen,
  cachedPrefixTokens,
  connectedState,
  KEY_PREFIX,
  sendWarmup,
  cacheTtlMs,
  warmupTiming,
  warmupTooLate,
  type ModelRequest,
} from "./request";
import {
  idlePeriodOutcome,
  idlePeriodSavings,
  recordIdlePeriodSavings,
  recordWarmupCost,
} from "./savings";

const TOOL_WAIT_GAPS_KEY = `${KEY_PREFIX}:gaps:tool_wait`;
const TOOL_WAIT_GAPS_MAX = 2_000;
const TOOL_WAIT_GAPS_TTL_MS = 30 * 24 * 60 * MINUTE_MS;
const MIN_RECORDED_TOOL_WAIT_MS = 2 * MINUTE_MS;
const STORED_WAIT_TTL_MS = 60 * MINUTE_MS;

const storedWaitSchema = z
  .object({
    modelId: z.string(),
    startedAtMs: z.number(),
    prefixTokens: z.number(),
    warmed: z.boolean(),
    warmups: z.number().int().nonnegative().optional(),
    engine: compat__turnEngineSchema.optional(),
  })
  .strict();

type StoredWait = z.output<typeof storedWaitSchema>;

const storedWaitKey = (threadId: string) =>
  `${KEY_PREFIX}:tool_wait:open:${threadId}`;

export interface ToolWaitWarmer {
  record(request: ModelRequest, message: AssistantMessage): Promise<void>;
  stop(): void;
  toolsReturned(): void;
  end(turnEnded?: boolean): Promise<void>;
}

interface WarmCache {
  request: ModelRequest;
  prefixTokens: number;
  ttlMs: number;
}

interface Waiting {
  request: ModelRequest;
  prefixTokens: number;
  warmed: boolean;
  warmups: number;
}

export function createToolWaitWarmer(
  app: Pick<
    AppContext,
    "config" | "sql" | "state" | "stores" | "gatewayProviderCopies"
  >,
  threadId: string,
  engine: TurnEngine,
): ToolWaitWarmer {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let waiting: Waiting | undefined;
  let firstRequest = true;
  let returnedAtMs: number | undefined;
  let generation = 0;

  const schedule = (cache: WarmCache, refreshedAtMs: number, cycle: number) => {
    const current = generation;
    const { cacheExpiresAtMs, delayMs } = warmupTiming(
      refreshedAtMs,
      cache.ttlMs,
    );
    timer = setTimeout(
      () => {
        timer = undefined;
        void warm(cache, cacheExpiresAtMs, cycle, current);
      },
      Math.max(0, delayMs),
    );
    timer.unref?.();
  };

  const warm = (
    cache: WarmCache,
    cacheExpiresAtMs: number,
    cycle: number,
    current: number,
  ) => {
    const { request, prefixTokens } = cache;
    const attributes: Record<string, unknown> = {
      "app.cache_warming.cycle": cycle,
      "app.cache_warming.prefix_tokens": prefixTokens,
      "app.cache_warming.trigger": "tool_wait",
    };
    return withSpan(
      "cache_warming.warmup",
      "cache_warming.warmup",
      {
        conversationId: threadId,
        modelId: request.model.id,
        turnEngine: engine,
      },
      async (setSpanAttributes) => {
        const setOutcome = (
          outcome: string,
          extra: Record<string, unknown> = {},
        ) =>
          setSpanAttributes({
            ...attributes,
            ...extra,
            "app.cache_warming.outcome": outcome,
          });
        const skip = (reason: string) => {
          const skipReason = { "app.cache_warming.skip_reason": reason };
          logInfo("cache_warming.warmup.skipped", {
            ...attributes,
            ...skipReason,
          });
          setOutcome("skipped", skipReason);
        };
        if (warmupTooLate(cacheExpiresAtMs)) {
          skip("cache_expired");
          return;
        }
        try {
          const state = await connectedState(app);
          if (await breakerOpen(state, request.model.id)) {
            skip("breaker_open");
            return;
          }
          const decision = decideWarmup({
            conversationGapsMs: [],
            globalGapsMs: await state.getList<number>(TOOL_WAIT_GAPS_KEY),
            idleMs: Date.now() - request.startedAtMs,
            idleHorizonMs: IDLE_HORIZON_MS,
            cacheExpiryIdleMs: cacheExpiresAtMs - request.startedAtMs,
            cacheTtlMs: cache.ttlMs,
            prefixTokens,
            cacheReadPrice: request.model.cost.cacheRead,
            cacheWritePrice: request.model.cost.cacheWrite,
          });
          attributes["app.cache_warming.return_probability"] =
            decision.returnProbability;
          attributes["app.cache_warming.returns_per_warmup"] =
            decision.returnsPerWarmup;
          attributes["app.cache_warming.threshold"] = decision.threshold;
          if (current !== generation) {
            setOutcome("skipped", {
              "app.cache_warming.skip_reason": "stopped",
            });
            return;
          }
          if (!decision.warm) {
            skip(decision.reason);
            return;
          }
          const startedAtMs = Date.now();
          const warmup = await sendWarmup(app, state, {
            conversationId: threadId,
            modelId: request.model.id,
            context: request.context,
            ...(request.reasoning
              ? { reasoning: request.reasoning }
              : undefined),
            prefixTokens,
          });
          Object.assign(attributes, warmup.attributes);
          if (warmup.refreshed) {
            logInfo("cache_warming.warmup.completed", attributes);
            setOutcome("completed");
            if (current === generation) {
              if (waiting) waiting.warmups += 1;
              schedule(cache, startedAtMs, cycle + 1);
            }
          } else {
            logWarn("cache_warming.warmup.failed", attributes);
            setOutcome("missed");
          }
          await recordWarmupCost(app, request.model.id, warmup.costUsd);
        } catch (error) {
          logWarn("cache_warming.warmup.failed", {
            ...attributes,
            "exception.message":
              error instanceof Error ? error.message : String(error),
          });
          setOutcome("failed", {
            "error.type": error instanceof Error ? error.name : typeof error,
          });
          setSpanStatus("error");
        }
      },
      attributes,
    );
  };

  const stop = () => {
    generation += 1;
    clearTimeout(timer);
    timer = undefined;
  };

  const recordWait = async (waitMs: number) => {
    if (waitMs < MIN_RECORDED_TOOL_WAIT_MS) return;
    const state = await connectedState(app);
    await state.appendToList(TOOL_WAIT_GAPS_KEY, waitMs, {
      maxLength: TOOL_WAIT_GAPS_MAX,
      ttlMs: TOOL_WAIT_GAPS_TTL_MS,
    });
  };

  const takeStoredWait = async (): Promise<StoredWait | undefined> => {
    const state = await connectedState(app);
    const key = storedWaitKey(threadId);
    const stored = await state.get(key);
    if (stored === null) return undefined;
    await state.delete(key);
    return storedWaitSchema.parse(stored);
  };

  const recordSavings = async (
    previous: StoredWait,
    request: ModelRequest,
    message: AssistantMessage,
  ) => {
    const ttlMs = providerCacheTtlMs(previous.modelId);
    if (ttlMs === undefined) return;
    const gap = {
      cacheTtlMs: ttlMs,
      gapMs: request.startedAtMs - previous.startedAtMs,
    };
    const savings = idlePeriodSavings({
      ...gap,
      prefixTokens: previous.prefixTokens,
      cacheRead: message.usage.cacheRead,
      cacheWrite: message.usage.cacheWrite,
      cacheReadPrice: request.model.cost.cacheRead,
      cacheWritePrice: request.model.cost.cacheWrite,
    });
    if (!savings) return;
    await recordIdlePeriodSavings(app, previous.modelId, savings, {
      warmed: previous.warmed,
      outcome: idlePeriodOutcome(gap, savings, previous.warmups ?? 0),
      engine: previous.engine,
    });
  };

  const storedWait = (open: Waiting): StoredWait => ({
    modelId: open.request.model.id,
    startedAtMs: open.request.startedAtMs,
    prefixTokens: open.prefixTokens,
    warmed: open.warmed,
    warmups: open.warmups,
    engine,
  });

  return {
    async record(request, message) {
      stop();
      const previous = waiting;
      const stored =
        !previous && firstRequest ? await takeStoredWait() : undefined;
      firstRequest = false;
      returnedAtMs = undefined;
      const prefixTokens = cachedPrefixTokens(message);
      const ttlMs = cacheTtlMs(request);
      const warmed =
        prefixTokens >= MIN_WARMUP_PREFIX_TOKENS && ttlMs !== undefined;
      waiting =
        message.stopReason === "toolUse"
          ? { request, prefixTokens, warmed, warmups: 0 }
          : undefined;
      if (waiting && ttlMs !== undefined && warmed) {
        schedule({ request, prefixTokens, ttlMs }, request.startedAtMs, 1);
      }
      if (previous) {
        await recordWait(request.startedAtMs - previous.request.startedAtMs);
        await recordSavings(storedWait(previous), request, message);
      } else if (stored) {
        await recordSavings(stored, request, message);
      }
    },
    stop,
    toolsReturned() {
      stop();
      if (waiting) returnedAtMs ??= Date.now();
    },
    async end(turnEnded = false) {
      stop();
      const open = waiting;
      const returned = returnedAtMs;
      waiting = undefined;
      returnedAtMs = undefined;
      if (!open) return;
      if (!turnEnded) {
        const state = await connectedState(app);
        await state.set(
          storedWaitKey(threadId),
          storedWait(open),
          STORED_WAIT_TTL_MS,
        );
      }
      if (returned !== undefined) {
        await recordWait(returned - open.request.startedAtMs);
        return;
      }
      if (Date.now() - open.request.startedAtMs >= MIN_RECORDED_TOOL_WAIT_MS) {
        await recordWait(NO_REPLY_GAP_MS);
      }
    },
  };
}
