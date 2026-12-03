import * as z from "zod";

/** The visibility of a Conversation after a publish. */
export const publishConversationResponseSchema = z
  .object({ visibility: z.literal("public") })
  .strict();

export type PublishConversationResponse = z.infer<
  typeof publishConversationResponseSchema
>;
