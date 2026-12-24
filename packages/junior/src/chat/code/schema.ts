import * as z from "zod";
import { codeChangeStateSchema } from "@sentry/junior-plugin-api";

export const codeChangeSummarySchema = z
  .object({
    closed: z.number().int().nonnegative(),
    costUsd: z.number().nonnegative().optional(),
    created: z.number().int().nonnegative(),
    idle: z.number().int().nonnegative(),
    medianCostUsd: z.number().nonnegative().optional(),
    medianMergeTimeMs: z.number().nonnegative().optional(),
    merged: z.number().int().nonnegative(),
    mergeRate: z.number().min(0).max(1).optional(),
    open: z.number().int().nonnegative(),
  })
  .strict();

export const IDLE_CHANGE_DAYS = 7;

export const codeMetricBucketSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2})?$/);

export const codeActivityDaySchema = z
  .object({
    closed: z.number().int().nonnegative(),
    created: z.number().int().nonnegative(),
    date: codeMetricBucketSchema,
    merged: z.number().int().nonnegative(),
  })
  .strict();

export const codeRepositorySummarySchema = z
  .object({
    closed: z.number().int().nonnegative(),
    created: z.number().int().nonnegative(),
    id: z.string().uuid(),
    medianCostUsd: z.number().nonnegative().optional(),
    merged: z.number().int().nonnegative(),
    mergeRate: z.number().min(0).max(1).optional(),
    name: z.string().min(1),
    open: z.number().int().nonnegative(),
    provider: z.string().min(1),
    url: z.string().url().optional(),
  })
  .strict();

export const codeChangeStackSchema = z
  .object({
    id: z.string().min(1),
    kind: z.enum(["automation", "conversation"]),
    title: z.string().optional(),
  })
  .strict();

export const codeChangeSummaryReportSchema = z
  .object({
    closedAt: z.string().optional(),
    id: z.string().uuid(),
    lastActivityAt: z.string().optional(),
    mergedAt: z.string().optional(),
    number: z.number().int().positive(),
    openedAt: z.string(),
    provider: z.string().min(1),
    repository: z.string().min(1),
    stack: codeChangeStackSchema.optional(),
    state: codeChangeStateSchema,
    title: z.string().optional(),
    url: z.string().url().optional(),
  })
  .strict();

export const codeOverviewReportSchema = z
  .object({
    activityDays: z.array(codeActivityDaySchema),
    activityHours: z.array(codeActivityDaySchema).optional(),
    activitySixHours: z.array(codeActivityDaySchema).optional(),
    changes: z.array(codeChangeSummaryReportSchema),
    generatedAt: z.string(),
    repositories: z.array(codeRepositorySummarySchema),
    summary: codeChangeSummarySchema,
    windowEnd: z.string(),
    windowStart: z.string(),
  })
  .strict();

export const codeChangeSearchQuerySchema = z
  .object({ q: z.string().trim().min(1).max(100) })
  .strict();

export const mentionableCodeChangeSchema = z
  .object({
    number: z.number().int(),
    repository: z.string(),
    state: codeChangeStateSchema,
    title: z.string().nullable(),
    url: z.string(),
  })
  .strict();

export const codeChangeSearchReportSchema = z
  .object({ changes: z.array(mentionableCodeChangeSchema) })
  .strict();

export const codeRepositoryIdFields = { repositoryId: z.string().uuid() };

export const codeRepositoryParamsSchema = z
  .object(codeRepositoryIdFields)
  .strict();

export const codeRepositoryQuerySchema = z
  .object({ state: codeChangeStateSchema.optional() })
  .strict();

export const codeRepositoryReportSchema = z
  .object({
    activityDays: z.array(codeActivityDaySchema),
    activityHours: z.array(codeActivityDaySchema).optional(),
    activitySixHours: z.array(codeActivityDaySchema).optional(),
    changeCounts: z
      .object({
        closed: z.number().int().nonnegative(),
        merged: z.number().int().nonnegative(),
        open: z.number().int().nonnegative(),
      })
      .strict(),
    changes: z.array(codeChangeSummaryReportSchema),
    generatedAt: z.string(),
    repository: z
      .object({
        id: z.string().uuid(),
        name: z.string().min(1),
        provider: z.string().min(1),
        url: z.string().url().optional(),
      })
      .strict(),
    summary: codeChangeSummarySchema,
    windowEnd: z.string(),
    windowStart: z.string(),
    workspaces: z.array(
      z.object({ id: z.string().min(1), name: z.string().min(1) }).strict(),
    ),
  })
  .strict();

export const codePersonReportSchema = z
  .object({
    activityDays: z.array(codeActivityDaySchema),
    activityHours: z.array(codeActivityDaySchema).optional(),
    activitySixHours: z.array(codeActivityDaySchema).optional(),
    changes: z.array(codeChangeSummaryReportSchema),
    generatedAt: z.string(),
    nextCursor: z.string().optional(),
    summary: codeChangeSummarySchema,
    windowEnd: z.string(),
    windowStart: z.string(),
  })
  .strict();

export const personCodeQuerySchema = z
  .object({
    cursor: z.string().min(1).max(500).optional(),
  })
  .strict();

export type CodeActivityDay = z.infer<typeof codeActivityDaySchema>;
export type CodeChangeSearchReport = z.infer<
  typeof codeChangeSearchReportSchema
>;
export type CodeChangeStack = z.infer<typeof codeChangeStackSchema>;
export type CodeChangeSummaryReport = z.infer<
  typeof codeChangeSummaryReportSchema
>;
export type CodeOverviewReport = z.infer<typeof codeOverviewReportSchema>;
export type CodePersonReport = z.infer<typeof codePersonReportSchema>;
export type CodeRepositoryReport = z.infer<typeof codeRepositoryReportSchema>;
export type CodeRepositorySummary = z.infer<typeof codeRepositorySummarySchema>;
export type MentionableCodeChange = z.infer<typeof mentionableCodeChangeSchema>;
