import * as z from "zod";

/** Public Slack channel Location that a dashboard Thread moves to. */
export const continueThreadInSlackBodySchema = z
  .object({ locationId: z.string().min(1) })
  .strict();

/** The Slack thread where the Thread now continues. */
export const continueThreadInSlackResponseSchema = z
  .object({
    threadId: z.string().min(1),
    channelName: z.string().min(1).optional(),
    locationUrl: z.string().url().optional(),
  })
  .strict();

export type ContinueThreadInSlackBody = z.infer<
  typeof continueThreadInSlackBodySchema
>;
export type ContinueThreadInSlackResponse = z.infer<
  typeof continueThreadInSlackResponseSchema
>;
