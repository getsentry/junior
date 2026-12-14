/** Own the agent tool results of the cache warming reads, in snake_case. */
import * as z from "zod";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import type {
  CacheHealthReport,
  CacheWarmingSavingsReport,
} from "../schema/cache-warming";

const usd = z.number();
const count = z.number().int().nonnegative();

const agentSavingsSchema = z
  .object({
    idle_periods: count,
    hits: count.describe("Idle periods whose next call read the warmed cache."),
    saved_usd: usd.describe("Cache writes that the hits avoided."),
    warmup_cost_usd: usd,
    net_savings_usd: usd.describe("Saved less warmup cost. Can be negative."),
    oracle_savings_usd: usd.describe(
      "Savings of an ideal warmer that knew each gap.",
    ),
    unwarmed_idle_periods: count,
    unwarmed_oracle_savings_usd: usd,
  })
  .strict();

function agentSavings(
  savings: Omit<CacheWarmingSavingsReport["totals"], "effectiveness">,
) {
  return {
    idle_periods: savings.idlePeriods,
    hits: savings.hits,
    saved_usd: savings.savedUsd,
    warmup_cost_usd: savings.warmupCostUsd,
    net_savings_usd: savings.netSavingsUsd,
    oracle_savings_usd: savings.oracleSavingsUsd,
    unwarmed_idle_periods: savings.unwarmedIdlePeriods,
    unwarmed_oracle_savings_usd: savings.unwarmedOracleSavingsUsd,
  };
}

/** The savings report as the agent tool returns it. */
export const agentSavingsReportSchema = z
  .object({
    days: z.array(agentSavingsSchema.extend({ date: z.string() })),
    totals: agentSavingsSchema.extend({
      effectiveness: z
        .number()
        .nullable()
        .describe("Net savings over oracle savings. Null with no oracle."),
    }),
  })
  .strict();

/** Map the savings report to its agent tool result. */
export function agentSavingsReport(report: CacheWarmingSavingsReport) {
  return {
    days: report.days.map((day) => ({ date: day.date, ...agentSavings(day) })),
    totals: {
      ...agentSavings(report.totals),
      effectiveness: report.totals.effectiveness,
    },
  };
}

const agentCallsSchema = z
  .object({ calls: count, input_tokens: count, cache_write_tokens: count })
  .strict();

/** The cache health report as the agent tool returns it. */
export const agentCacheHealthSchema = z
  .object({
    window: z.enum(["24h", "7d"]),
    model_id: z.string().describe("The agent model whose calls count."),
    fetched_at: z.string(),
    stale: z
      .boolean()
      .describe("Sentry rate limited a newer read, so this is older."),
    buckets: z.array(
      agentCallsSchema.extend({
        start: z.string().describe("UTC bucket start, YYYY-MM-DDTHH."),
        full_rewrites: count.describe(
          "Calls that wrote over 50k tokens to the cache and read under 20k.",
        ),
      }),
    ),
    last_week: agentCallsSchema.describe("The same window a week earlier."),
    warmups: z
      .object({
        sent_by_turn_ending: z.record(z.string(), count),
        skip_reasons: z.record(z.string(), count),
        cost_usd: usd,
      })
      .strict(),
    idle_periods: z
      .object({
        saved: count,
        not_warmed: count,
        stopped_early: count,
        cache_lost: count,
        saved_usd: usd,
      })
      .strict(),
    breakers: z.array(
      z.object({ provider: z.string(), open: z.boolean() }).strict(),
    ),
    breaker_events: z.object({ opened: count, closed: count }).strict(),
  })
  .strict();

type Calls = { calls: number; inputTokens: number; cacheWriteTokens: number };

function agentCalls(calls: Calls) {
  return {
    calls: calls.calls,
    input_tokens: calls.inputTokens,
    cache_write_tokens: calls.cacheWriteTokens,
  };
}

// A report with no data has nothing to return, and the model can only tell
// the person why.
function unreadableHealthError(
  report: Exclude<CacheHealthReport, { status: "ok" }>,
): ToolInputError {
  switch (report.status) {
    case "unconfigured":
      return new ToolInputError(
        `Cache health needs these settings: ${report.missing.join(", ")}. No change to the call can fix this.`,
        { reason: "cache_health_unconfigured" },
      );
    case "denied":
      return new ToolInputError(
        "Sentry rejected the token that reads cache health. No change to the call can fix this.",
        { reason: "cache_health_denied" },
      );
    case "rate_limited":
    case "busy":
      return new ToolInputError(
        "Sentry has no cache health answer yet. Try again in a minute.",
        { reason: `cache_health_${report.status}` },
      );
  }
}

/** Map the cache health report to its agent tool result. */
export function agentCacheHealth(report: CacheHealthReport) {
  if (report.status !== "ok") throw unreadableHealthError(report);
  return {
    window: report.window,
    model_id: report.modelId,
    fetched_at: report.fetchedAt,
    stale: report.stale,
    buckets: report.buckets.map((bucket) => ({
      start: bucket.start,
      ...agentCalls(bucket),
      full_rewrites: bucket.fullRewrites,
    })),
    last_week: agentCalls(report.lastWeek),
    warmups: {
      sent_by_turn_ending: report.warmups.sentByTurnEnding,
      skip_reasons: report.warmups.skipReasons,
      cost_usd: report.warmups.costUsd,
    },
    idle_periods: {
      saved: report.idlePeriods.saved,
      not_warmed: report.idlePeriods.notWarmed,
      stopped_early: report.idlePeriods.stoppedEarly,
      cache_lost: report.idlePeriods.cacheLost,
      saved_usd: report.idlePeriods.savedUsd,
    },
    breakers: report.breakers,
    breaker_events: report.breakerEvents,
  };
}
