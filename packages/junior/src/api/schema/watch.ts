import { eventMatchSchema } from "@sentry/junior-plugin-api";
import * as z from "zod";

/**
 * One active Watch that a Conversation owns: its own, or one that a child agent
 * below it created.
 *
 * Viewers who cannot see private content get the resource type, event types,
 * and times, but not the label, intent, match filter, or url.
 */
export const threadWatchSchema = z
  .object({
    /** Absent when the Conversation itself created the Watch. */
    childAgent: z
      .object({
        threadId: z.string().min(1),
        /** Deprecated: use `threadId`. */
        conversationId: z.string().min(1).optional().meta({ deprecated: true }),
        name: z.string().min(1).optional(),
      })
      .strict()
      .optional(),
    createdAt: z.string().datetime(),
    events: z.array(z.string().min(1)).min(1),
    expiresAt: z.string().datetime(),
    /** Set only for a timer Watch. */
    firesAt: z.string().datetime().optional(),
    id: z.string().min(1),
    intent: z.string().min(1).optional(),
    label: z.string().min(1).optional(),
    match: eventMatchSchema.optional(),
    namespace: z.string().min(1),
    redacted: z.literal(true).optional(),
    resourceType: z.string().min(1),
    /** The web page of the watched resource, when its plugin names one. */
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

/** Active Watches that one Conversation owns, oldest first. */
export const threadWatchesReportSchema = z
  .object({
    threadId: z.string().min(1),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().min(1).optional().meta({ deprecated: true }),
    watches: z.array(threadWatchSchema),
  })
  .strict();

export type ThreadWatch = z.infer<typeof threadWatchSchema>;
export type ThreadWatchesReport = z.infer<typeof threadWatchesReportSchema>;
