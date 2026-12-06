import * as z from "zod";
import {
  actorIdentitySchema,
  conversationSummaryReportSchema,
} from "@/conversations/schema/conversation";
import { conversationStatsItemSchema } from "@/conversations/schema/stats";
import { dailyConversationActivitySchema } from "../activity";
import { juniorDestinationKindSchema } from "@/db/schema/destination-kind";

export const locationParamsSchema = z
  .object({ locationId: z.string().min(1) })
  .strict();

export const locationSummaryReportSchema = conversationStatsItemSchema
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

export const locationActorSummaryReportSchema = conversationStatsItemSchema
  .extend({ actor: actorIdentitySchema })
  .strict();

/** UTC day (`YYYY-MM-DD`) or hour (`YYYY-MM-DDTHH`) activity bucket key. */
export const locationMetricBucketSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}(T\d{2})?$/);

export const locationActivityDayReportSchema = z
  .object({
    date: locationMetricBucketSchema,
    privateConversations: z.number(),
    publicConversations: z.number(),
  })
  .strict();

export const locationDirectoryReportSchema = z
  .object({
    activityDays: z.array(locationActivityDayReportSchema),
    activityHours: z.array(locationActivityDayReportSchema).optional(),
    activitySixHours: z.array(locationActivityDayReportSchema).optional(),
    generatedAt: z.string(),
    locations: z.array(locationSummaryReportSchema),
    privateActivity: conversationStatsItemSchema,
    source: z.literal("conversation_index"),
    windowEnd: z.string(),
    windowStart: z.string(),
  })
  .strict();

export const locationDetailReportSchema = locationSummaryReportSchema
  .extend({
    activityDays: z.array(dailyConversationActivitySchema),
    activityHours: z.array(dailyConversationActivitySchema).optional(),
    activitySixHours: z.array(dailyConversationActivitySchema).optional(),
    actors: z.array(locationActorSummaryReportSchema),
    generatedAt: z.string(),
    recentConversations: z.array(conversationSummaryReportSchema),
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
