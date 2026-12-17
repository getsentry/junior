import * as z from "zod";

export const startQuickQuestionBodySchema = z
  .object({
    messageId: z.string().min(1).max(500),
    quote: z.string().trim().min(1).max(4_000),
    idempotencyKey: z.string().trim().min(1).max(200),
  })
  .strict();

export const startQuickQuestionResponseSchema = z
  .object({
    threadId: z.string(),
  })
  .strict();

export type StartQuickQuestionBody = z.infer<
  typeof startQuickQuestionBodySchema
>;
