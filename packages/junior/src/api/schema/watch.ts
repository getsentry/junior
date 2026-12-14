import { eventMatchSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";

export const threadWatchSchema = z
  .object({
    childAgent: z
      .object({
        threadId: z.string().min(1),
        name: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    createdAt: z.string().datetime(),
    events: z.array(z.string().min(1)).min(1),
    expiresAt: z.string().datetime(),
    firesAt: z.string().datetime().optional(),
    id: z.string().min(1),
    intent: z.string().min(1).optional(),
    label: z.string().min(1).optional(),
    match: eventMatchSchema.optional(),
    namespace: z.string().min(1),
    redacted: z.literal(true).optional(),
    resourceType: z.string().min(1),
    url: z.string().url().optional(),
  })
  .strict()
  .superRefine((data, context) => {
    if ((data.label === undefined) === (data.redacted !== true)) {
      context.addIssue({
        code: "custom",
        message: "watch label must be text or explicitly redacted",
      });
    }
    if (data.redacted && (data.intent || data.match || data.url)) {
      context.addIssue({
        code: "custom",
        message: "redacted watches must not expose an intent, match, or url",
      });
    }
  });

export const threadWatchesReportSchema = z
  .object({
    threadId: z.string().min(1),
    watches: z.array(threadWatchSchema),
  })
  .strict();

export type ThreadWatch = z.infer<typeof threadWatchSchema>;
export type ThreadWatchesReport = z.infer<typeof threadWatchesReportSchema>;
