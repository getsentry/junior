import * as z from "zod";
import { threadIdInput } from "@/threads/operations/inputs";

export const liveActivityResponseSchema = z.object(threadIdInput).strict();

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
