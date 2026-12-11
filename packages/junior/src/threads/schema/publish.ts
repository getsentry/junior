import * as z from "zod";

/** The visibility of a Conversation after a publish. */
export const publishThreadResponseSchema = z
  .object({ visibility: z.literal("public") })
  .strict();

export type PublishThreadResponse = z.infer<
  typeof publishThreadResponseSchema
>;
