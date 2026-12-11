import * as z from "zod";
import {
  actorIdentitySchema,
  threadSummaryReportSchema,
} from "@/threads/schema/thread";
import { threadStatsItemSchema } from "@/threads/schema/stats";
import { dailyThreadActivitySchema } from "../activity";
import { juniorDestinationKindSchema } from "@/db/schema/destination-kind";

export const locationParamsSchema = z
  .object({ locationId: z.string().min(1) })
  .strict();

export const locationSummaryReportSchema = threadStatsItemSchema
  .extend({
    id: z.string(),
    firstSeenAt: z.string(),
    kind: juniorDestinationKindSchema,
    lastSeenAt: z.string(),
    provider: z.string(),
    providerDestinationId: z.string(),
    visibility: z.literal("public"),
  })
  .strict();

export const locationActorSummaryReportSchema = threadStatsItemSchema
  .extend({ actor: actorIdentitySchema })
  .strict();

/** UTC day (`YYYY-MM-DD`) or hour (`YYYY-MM-DDTHH`) activity bucket key. */
export const locationMetricBucketSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2})?$/);

export const locationActivityDayReportSchema = z
  .object({
    date: locationMetricBucketSchema,
    privateThreads: z.number(),
    /** Deprecated: use `privateThreads`. */
    privateConversations: z.number().optional().meta({ deprecated: true }),
    publicThreads: z.number(),
    /** Deprecated: use `publicThreads`. */
    publicConversations: z.number().optional().meta({ deprecated: true }),
  })
  .strict();

export const locationDirectoryReportSchema = z
  .object({
    activityDays: z.array(locationActivityDayReportSchema),
    activityHours: z.array(locationActivityDayReportSchema).optional(),
    activitySixHours: z.array(locationActivityDayReportSchema).optional(),
    generatedAt: z.string(),
    locations: z.array(locationSummaryReportSchema),
    privateActivity: threadStatsItemSchema,
    source: z.literal("conversation_index"),
    windowEnd: z.string(),
    windowStart: z.string(),
  })
  .strict();

export const locationDetailReportSchema = locationSummaryReportSchema
  .extend({
    activityDays: z.array(dailyThreadActivitySchema),
    activityHours: z.array(dailyThreadActivitySchema).optional(),
    activitySixHours: z.array(dailyThreadActivitySchema).optional(),
    actors: z.array(locationActorSummaryReportSchema),
    generatedAt: z.string(),
    recentThreads: z.array(threadSummaryReportSchema),
    /** Deprecated: use `recentThreads`. */
    recentConversations: z
      .array(threadSummaryReportSchema)
      .optional()
      .meta({ deprecated: true }),
    source: z.literal("conversation_index"),
    windowEnd: z.string(),
    windowStart: z.string(),
  })
  .strict();

export type LocationSummaryReport = z.infer<typeof locationSummaryReportSchema>;
export type LocationActorSummaryReport = z.infer<
  typeof locationActorSummaryReportSchema
>;
export type LocationActivityDayReport = z.infer<
  typeof locationActivityDayReportSchema
>;
export type LocationDirectoryReport = z.infer<
  typeof locationDirectoryReportSchema
>;
export type LocationDetailReport = z.infer<typeof locationDetailReportSchema>;
export type LocationParams = z.infer<typeof locationParamsSchema>;
