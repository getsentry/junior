import type { AppContext } from "@/app/context-types";
import type { TurnEngine } from "@/chat/configuration/compat__turn-engine";
import { logWarn } from "@/chat/logging";
import { metrics } from "@/chat/sentry";
import { usdToMicroUsd } from "@/db/micro-usd";
import { addStats, type Stat } from "@/stats";
import {
  MIN_WARMUP_PREFIX_TOKENS,
  WARMUP_MARGIN_MS,
  warmupPrice,
} from "./model";

export const SAVINGS_NAMESPACE = "cache_warming";
const METRICS = {
  hits: "hits",
  idlePeriods: "idle_periods",
  oracleSavings: "oracle_savings_micro_usd",
  saved: "saved_micro_usd",
  unwarmedIdlePeriods: "unwarmed_idle_periods",
  unwarmedOracleSavings: "unwarmed_oracle_savings_micro_usd",
  warmupCost: "warmup_cost_micro_usd",
} as const;
const TTL_START_DELAY_MS = 10_000;
const PREFIX_SHARE = 0.5;

function warmupsNeeded(input: { cacheTtlMs: number; gapMs: number }): number {
  const lateMs = input.gapMs - input.cacheTtlMs - TTL_START_DELAY_MS;
  return lateMs <= 0
    ? 0
    : Math.ceil(lateMs / (input.cacheTtlMs - WARMUP_MARGIN_MS));
}

export interface IdlePeriodSavings {
  hit: boolean;
  oracleUsd: number;
  savedUsd: number;
}

export function idlePeriodSavings(input: {
  cacheTtlMs: number;
  gapMs: number;
  prefixTokens: number;
  cacheRead: number;
  cacheWrite: number;
  cacheReadPrice: number;
  cacheWritePrice: number;
}): IdlePeriodSavings | undefined {
  if (
    input.prefixTokens < MIN_WARMUP_PREFIX_TOKENS ||
    !(input.cacheReadPrice > 0) ||
    !(input.cacheWritePrice > input.cacheReadPrice)
  ) {
    return undefined;
  }
  const warmups = warmupsNeeded(input);
  if (warmups <= 0) return undefined;
  const minTokens = PREFIX_SHARE * input.prefixTokens;
  if (input.cacheRead + input.cacheWrite < minTokens) return undefined;
  const read = input.cacheReadPrice / 1_000_000;
  const write = input.cacheWritePrice / 1_000_000;
  const warmup = warmupPrice(read);
  if (warmups * warmup >= write - read) return undefined;
  const writeSavedUsd = input.prefixTokens * (write - read);
  const hit = input.cacheRead >= minTokens;
  return {
    hit,
    oracleUsd: writeSavedUsd - warmups * input.prefixTokens * warmup,
    savedUsd: hit ? writeSavedUsd : 0,
  };
}

export type IdlePeriodOutcome =
  | "saved"
  | "not_warmed"
  | "stopped_early"
  | "cache_lost";

export function idlePeriodOutcome(
  input: { cacheTtlMs: number; gapMs: number },
  savings: IdlePeriodSavings,
  warmups: number,
): IdlePeriodOutcome {
  if (savings.hit) return "saved";
  if (warmups === 0) return "not_warmed";
  return warmups < warmupsNeeded(input) ? "stopped_early" : "cache_lost";
}

export type SavingsCounts = Partial<Record<keyof typeof METRICS, number>>;

const savingsStats = (modelId: string, counts: SavingsCounts) =>
  Object.entries(counts).map(([metric, count]) => ({
    namespace: SAVINGS_NAMESPACE,
    metric: METRICS[metric as keyof typeof METRICS],
    name: modelId,
    count,
  }));

function periodCounts(
  savings: IdlePeriodSavings,
  warmed: boolean,
): SavingsCounts {
  const oracle = usdToMicroUsd(savings.oracleUsd);
  return {
    idlePeriods: 1,
    hits: savings.hit ? 1 : 0,
    oracleSavings: oracle,
    saved: usdToMicroUsd(savings.savedUsd),
    ...(!warmed
      ? { unwarmedIdlePeriods: 1, unwarmedOracleSavings: oracle }
      : undefined),
  };
}

async function addSavingsStats(
  app: Pick<AppContext, "sql">,
  modelId: string,
  counts: SavingsCounts,
): Promise<void> {
  try {
    await addStats(app, savingsStats(modelId, counts));
  } catch (error) {
    logWarn("cache_warming.savings.record_failed", {
      "gen_ai.request.model": modelId,
      "exception.message":
        error instanceof Error ? error.message : String(error),
    });
  }
}

export async function recordIdlePeriodSavings(
  app: Pick<AppContext, "sql">,
  modelId: string,
  savings: IdlePeriodSavings,
  period: {
    warmed: boolean;
    outcome: IdlePeriodOutcome;
    engine?: TurnEngine | undefined;
  },
): Promise<void> {
  metrics.distribution(
    "cache_warming.idle_period.saved_usd",
    savings.savedUsd,
    {
      attributes: {
        "app.cache_warming.idle_outcome": period.outcome,
        "gen_ai.request.model": modelId,
        ...(period.engine ? { "app.turn.engine": period.engine } : undefined),
      },
    },
  );
  await addSavingsStats(app, modelId, periodCounts(savings, period.warmed));
}

export async function recordWarmupCost(
  app: Pick<AppContext, "sql">,
  modelId: string,
  costUsd: number,
): Promise<void> {
  await addSavingsStats(app, modelId, { warmupCost: usdToMicroUsd(costUsd) });
}

export interface SavingsTotals {
  hits: number;
  idlePeriods: number;
  oracleSavingsMicroUsd: number;
  savedMicroUsd: number;
  unwarmedIdlePeriods: number;
  unwarmedOracleSavingsMicroUsd: number;
  warmupCostMicroUsd: number;
}

export function savingsTotals(stats: readonly Stat[]): SavingsTotals {
  const sum = (metric: string) =>
    stats
      .filter(
        (stat) =>
          stat.namespace === SAVINGS_NAMESPACE && stat.metric === metric,
      )
      .reduce((total, stat) => total + stat.count, 0);
  return {
    hits: sum(METRICS.hits),
    idlePeriods: sum(METRICS.idlePeriods),
    oracleSavingsMicroUsd: sum(METRICS.oracleSavings),
    savedMicroUsd: sum(METRICS.saved),
    unwarmedIdlePeriods: sum(METRICS.unwarmedIdlePeriods),
    unwarmedOracleSavingsMicroUsd: sum(METRICS.unwarmedOracleSavings),
    warmupCostMicroUsd: sum(METRICS.warmupCost),
  };
}
