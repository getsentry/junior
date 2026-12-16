import * as z from "zod";

export const cacheWarmingBreakerSchema = z
  .object({ provider: z.string(), open: z.boolean() })
  .strict();

export const cacheWarmingBreakerListSchema = z
  .object({ breakers: z.array(cacheWarmingBreakerSchema) })
  .strict();

export const cacheWarmingBreakerParamsSchema = z
  .object({
    provider: z
      .string()
      .regex(/^[a-z][a-z0-9-]*$/)
      .max(64),
  })
  .strict();

export const closeCacheWarmingBreakerResponseSchema = z
  .object({ closed: z.literal(true) })
  .strict();

export const cacheWarmingSavingsQuerySchema = z
  .object({
    days: z
      .enum(["1", "7", "30", "90"])
      .default("30")
      .transform((days) => Number(days)),
  })
  .strict();

const cacheWarmingSavingsSchema = z
  .object({
    idlePeriods: z.number().int().nonnegative(),
    hits: z.number().int().nonnegative(),
    savedUsd: z.number().nonnegative(),
    warmupCostUsd: z.number().nonnegative(),
    oracleSavingsUsd: z.number().nonnegative(),
    unwarmedIdlePeriods: z.number().int().nonnegative(),
    unwarmedOracleSavingsUsd: z.number().nonnegative(),
  })
  .strict();

export const cacheWarmingSavingsReportSchema = z
  .object({
    days: z.array(
      cacheWarmingSavingsSchema.extend({
        date: z.string(),
        netSavingsUsd: z.number(),
      }),
    ),
    totals: cacheWarmingSavingsSchema.extend({
      netSavingsUsd: z.number(),
      effectiveness: z.number().nullable(),
    }),
  })
  .strict();

export type CacheWarmingSavingsReport = z.output<
  typeof cacheWarmingSavingsReportSchema
>;

export const cacheHealthQuerySchema = z
  .object({ window: z.enum(["24h", "7d"]).default("24h") })
  .strict();

const cacheHealthCallsSchema = z
  .object({
    calls: z.number().int().nonnegative(),
    inputTokens: z.number().int().nonnegative(),
    cacheWriteTokens: z.number().int().nonnegative(),
  })
  .strict();

const cacheHealthDataSchema = z
  .object({
    status: z.literal("ok"),
    window: z.enum(["24h", "7d"]),
    modelId: z.string(),
    fetchedAt: z.string(),
    stale: z.boolean(),
    buckets: z.array(
      cacheHealthCallsSchema.extend({
        start: z.string(),
        fullRewrites: z.number().int().nonnegative(),
      }),
    ),
    lastWeek: cacheHealthCallsSchema,
    warmups: z
      .object({
        sentByTurnEnding: z.record(z.string(), z.number().int().nonnegative()),
        skipReasons: z.record(z.string(), z.number().int().nonnegative()),
        costUsd: z.number().nonnegative(),
      })
      .strict(),
    idlePeriods: z
      .object({
        saved: z.number().int().nonnegative(),
        notWarmed: z.number().int().nonnegative(),
        stoppedEarly: z.number().int().nonnegative(),
        cacheLost: z.number().int().nonnegative(),
        savedUsd: z.number().nonnegative(),
      })
      .strict(),
    breakers: z.array(cacheWarmingBreakerSchema),
    breakerEvents: z
      .object({
        opened: z.number().int().nonnegative(),
        closed: z.number().int().nonnegative(),
      })
      .strict(),
  })
  .strict();

export const cacheHealthReportSchema = z.discriminatedUnion("status", [
  cacheHealthDataSchema,
  z
    .object({
      status: z.literal("unconfigured"),
      missing: z.array(
        z.enum(["SENTRY_DSN", "SENTRY_ORG_SLUG", "SENTRY_READ_TOKEN"]),
      ),
    })
    .strict(),
  z.object({ status: z.literal("denied") }).strict(),
  z.object({ status: z.literal("rate_limited") }).strict(),
  z.object({ status: z.literal("busy") }).strict(),
]);

export type CacheHealthReport = z.output<typeof cacheHealthReportSchema>;
