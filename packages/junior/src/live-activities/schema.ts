import * as z from "zod";

export const threadLiveActivitySchema = z
  .object({
    enabled: z.boolean(),
    pinned: z.boolean(),
  })
  .strict();

export const automationLiveActivitySchema = z
  .object({ enabled: z.boolean() })
  .strict();

export const LIVE_ACTIVITY_STALE_MINUTES = [15, 30, 60, 120, 240, 480];

export const liveActivitySettingsSchema = z
  .object({
    pinnedThreads: z.boolean(),
    staleMinutes: z.number().int().min(5).max(720),
  })
  .strict();

export const liveActivitySettingsBodySchema = liveActivitySettingsSchema
  .partial()
  .strict();

export type LiveActivitySettings = z.output<typeof liveActivitySettingsSchema>;

export type ThreadLiveActivity = z.output<typeof threadLiveActivitySchema>;
