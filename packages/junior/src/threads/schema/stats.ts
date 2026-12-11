import * as z from "zod";

// Conversation stats report schemas. Conversation detail and event schemas
// live in `conversation.ts`.

export const threadStatsItemSchema = z
  .object({
    active: z.number(),
    threads: z.number(),
    /** Deprecated: use `threads`. */
    conversations: z.number().optional().meta({ deprecated: true }),
    durationMs: z.number(),
    failed: z.number(),
    label: z.string(),
    costUsd: z.number().optional(),
    tokens: z.number().optional(),
  })
  .strict();

/** UTC day (`YYYY-MM-DD`) or hour (`YYYY-MM-DDTHH`) activity bucket key. */
export const threadMetricBucketSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2})?$/);

export const threadMetricDaySchema = z
  .object({
    cachedInputTokens: z.number().optional(),
    cacheCreationTokens: z.number().optional(),
    threads: z.number(),
    /** Deprecated: use `threads`. */
    conversations: z.number().optional().meta({ deprecated: true }),
    costUsd: z.number().optional(),
    date: threadMetricBucketSchema,
    durationMs: z.number(),
    inputTokens: z.number().optional(),
    /** Conversation cost split to `mergedCodeChanges`. */
    mergedCodeChangeCostUsd: z.number().optional(),
    /** Code changes merged in this bucket. */
    mergedCodeChanges: z.number().optional(),
    tokens: z.number().optional(),
  })
  .strict();

/**
 * Model spend of one UTC day, split by the Turn Actor. `people` counts the
 * verified people with a Turn that day. The other costs are overhead: Turns
 * whose Actor is not a verified person, split by their root Conversation.
 */
export const personSpendDaySchema = z
  .object({
    /** Overhead in Automation runs. */
    automationCostUsd: z.number(),
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    /** Overhead in Conversations that a verified person started. */
    eventCostUsd: z.number(),
    /** Median spend of one active person. Absent on a day with no person. */
    medianPersonCostUsd: z.number().optional(),
    /** Overhead in every other Conversation. */
    otherCostUsd: z.number(),
    people: z.number(),
    personCostUsd: z.number(),
  })
  .strict();

export const guardianMetricDaySchema = z
  .object({
    allow: z.number(),
    ask: z.number(),
    costUsd: z.number().optional(),
    date: threadMetricBucketSchema,
    deny: z.number(),
    requests: z.number(),
  })
  .strict();

export const guardianStatsSchema = z
  .object({
    allow: z.number(),
    ask: z.number(),
    costUsd: z.number().optional(),
    deny: z.number(),
    metricDays: z.array(guardianMetricDaySchema),
    metricHours: z.array(guardianMetricDaySchema).optional(),
    metricSixHours: z.array(guardianMetricDaySchema).optional(),
    requests: z.number(),
  })
  .strict();

export const threadStatsReportSchema = z
  .object({
    generatedAt: z.string(),
    guardian: guardianStatsSchema,
    metricDays: z.array(threadMetricDaySchema),
    metricHours: z.array(threadMetricDaySchema).optional(),
    metricSixHours: z.array(threadMetricDaySchema).optional(),
    personSpendDays: z.array(personSpendDaySchema),
    source: z.literal("conversation_index"),
    windowEnd: z.string(),
    windowStart: z.string(),
  })
  .strict();

export type ThreadStatsItem = z.infer<typeof threadStatsItemSchema>;
export type ThreadMetricDay = z.infer<typeof threadMetricDaySchema>;
export type PersonSpendDay = z.infer<typeof personSpendDaySchema>;
export type GuardianMetricDay = z.infer<typeof guardianMetricDaySchema>;
export type GuardianStats = z.infer<typeof guardianStatsSchema>;
export type ThreadStatsReport = z.infer<typeof threadStatsReportSchema>;
