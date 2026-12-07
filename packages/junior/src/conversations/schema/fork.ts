import * as z from "zod";

/** Body of a request to start a Quick question at one assistant reply. */
export const forkConversationBodySchema = z
  .object({
    /** Assistant reply that ends the copied history. */
    messageId: z.string().min(1).max(500),
    idempotencyKey: z.string().trim().min(1).max(200),
    /** The reply text that the person asks about. */
    quickQuestion: z
      .object({ quote: z.string().trim().min(1).max(4_000) })
      .strict(),
  })
  .strict();

/** The hidden Conversation of the Quick question. */
export const forkConversationResponseSchema = z
  .object({ conversationId: z.string() })
  .strict();

export type ForkConversationBody = z.infer<typeof forkConversationBodySchema>;
