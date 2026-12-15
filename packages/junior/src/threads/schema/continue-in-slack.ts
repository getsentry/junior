import * as z from "zod";

export const continueThreadInSlackBodySchema = z
  .object({ locationId: z.string().min(1) })
  .strict();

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
