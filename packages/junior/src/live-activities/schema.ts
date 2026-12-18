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

export const liveActivitySettingsSchema = z
  .object({ pinnedThreads: z.boolean() })
  .strict();

export type ThreadLiveActivity = z.output<typeof threadLiveActivitySchema>;
