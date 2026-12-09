/**
 * What cache warming saves, as daily `junior_stats` counters for the System
 * page.
 *
 * When the next model call ends an idle period, the period counts once,
 * whether or not warmups ran. A period with no warm state counts too, such as
 * one whose snapshot was too large, so the oracle shows the gaps that the
 * warmer never covered. A hit saves the cache write that the call would have
 * made without warming. The oracle is what an ideal warmer saves: it knows the
 * gap, so it sends only the warmups that the gap needs, and only when they cost
 * less than the write. Each warmup adds its own cost when it runs, so
 * warmups of periods with no return count too. A tool wait counts as an idle
 * period (`tool-wait.ts`).
 */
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

/** `junior_stats` namespace of the cache warming counters. */
export const SAVINGS_NAMESPACE = "cache_warming";
// Dollar counters store whole micro-USD.
const METRICS = {
  hits: "hits",
  idlePeriods: "idle_periods",
  oracleSavings: "oracle_savings_micro_usd",
  saved: "saved_micro_usd",
  unwarmedIdlePeriods: "unwarmed_idle_periods",
  unwarmedOracleSavings: "unwarmed_oracle_savings_micro_usd",
  warmupCost: "warmup_cost_micro_usd",
} as const;
// The provider starts its TTL clock a few seconds after the request starts.
// Reads still hit until about 310s after a request with a 300s TTL.
const TTL_START_DELAY_MS = 10_000;
// A call that read at least this share of the prefix hit the cache. A call
// whose cached tokens are below it had a smaller context, as after compaction,
// or no usage.
const PREFIX_SHARE = 0.5;

// Warmups that keep the cache until a return `gapMs` after the request that
// started the idle period. Each one keeps it for one more TTL, less the warmup
// margin. None when the cache lives through the gap.
function warmupsNeeded(input: { cacheTtlMs: number; gapMs: number }): number {
  const lateMs = input.gapMs - input.cacheTtlMs - TTL_START_DELAY_MS;
  return lateMs <= 0
    ? 0
    : Math.ceil(lateMs / (input.cacheTtlMs - WARMUP_MARGIN_MS));
}

/** Dollar savings of one idle period that counts. */
export interface IdlePeriodSavings {
  hit: boolean;
  oracleUsd: number;
  savedUsd: number;
}

/**
 * Return the savings of an idle period that a call ends `gapMs` after the
 * request that started it. Return none for a period that does not count: the
 * prefix is too small to warm, the model has no cache prices that warming
 * pays for, the cache lived through the gap without warmups, the context
 * shrank, or warming could never pay for the gap. Prices are in dollars per
 * million tokens.
 */
export function idlePeriodSavings(input: {
  cacheTtlMs: number;
  gapMs: number;
  prefixTokens: number;
  /** Cache tokens of the call that ends the idle period. */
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
  // A warmup costs what the stop rule prices it at, a bit more than a read.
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

/**
 * What happened to an idle period that counts. `stopped_early`: warmups
 * stopped before the return, so its cache expired. `cache_lost`: the warmups
 * reached the return, but the provider no longer had the cache.
 */
export type IdlePeriodOutcome =
  | "saved"
  | "not_warmed"
  | "stopped_early"
  | "cache_lost";

/**
 * Return the outcome of an idle period that `idlePeriodSavings` counted.
 * `warmups` is the count of warmups that refreshed its cache.
 */
export function idlePeriodOutcome(
  input: { cacheTtlMs: number; gapMs: number },
  savings: IdlePeriodSavings,
  warmups: number,
): IdlePeriodOutcome {
  if (savings.hit) return "saved";
  if (warmups === 0) return "not_warmed";
  return warmups < warmupsNeeded(input) ? "stopped_early" : "cache_lost";
}

/** Counter amounts, by metric. */
export type SavingsCounts = Partial<Record<keyof typeof METRICS, number>>;

const savingsStats = (modelId: string, counts: SavingsCounts) =>
  Object.entries(counts).map(([metric, count]) => ({
    namespace: SAVINGS_NAMESPACE,
    metric: METRICS[metric as keyof typeof METRICS],
    name: modelId,
    count,
  }));

// Counter amounts of one idle period.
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

// The counters only report savings. A failure to write them is logged and
// does not change warming.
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

/**
 * Count one idle period that counts, as `idlePeriodSavings` returned it.
 * `warmed` is false for a period with no warm state.
 *
 * The System page reads the outcomes of recent periods from the unsampled
 * `cache_warming.idle_period.saved_usd` metric: one value per period, with
 * its outcome. The daily counters stay in Postgres.
 */
export async function recordIdlePeriodSavings(
  app: Pick<AppContext, "sql">,
  modelId: string,
  savings: IdlePeriodSavings,
  period: {
    warmed: boolean;
    outcome: IdlePeriodOutcome;
    /** Engine of the Turn that started the period, when known. */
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

/** Add the cost of one warmup call. */
export async function recordWarmupCost(
  app: Pick<AppContext, "sql">,
  modelId: string,
  costUsd: number,
): Promise<void> {
  await addSavingsStats(app, modelId, { warmupCost: usdToMicroUsd(costUsd) });
}

/** Savings totals of a set of counters. Dollar totals are in micro-USD. */
export interface SavingsTotals {
  hits: number;
  idlePeriods: number;
  oracleSavingsMicroUsd: number;
  savedMicroUsd: number;
  unwarmedIdlePeriods: number;
  unwarmedOracleSavingsMicroUsd: number;
  warmupCostMicroUsd: number;
}

/** Sum the cache warming counters of these stats over all models. */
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
