import * as z from "zod";

/** Body of a request to start a Quick question about one assistant reply. */
export const startQuickQuestionBodySchema = z
  .object({
    /** The assistant reply that the question is about. */
    messageId: z.string().min(1).max(500),
    /** The reply text that the person asks about. */
    quote: z.string().trim().min(1).max(4_000),
    idempotencyKey: z.string().trim().min(1).max(200),
  })
  .strict();

/** The Conversation of the Quick question. */
export const startQuickQuestionResponseSchema = z
  .object({
    threadId: z.string(),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().optional().meta({ deprecated: true }),
  })
  .strict();

export type StartQuickQuestionBody = z.infer<
  typeof startQuickQuestionBodySchema
>;
