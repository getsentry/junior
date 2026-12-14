import * as z from "zod";

export const pinThreadBodySchema = z
  .object({
    pinned: z
      .boolean()
      .default(true)
      .describe("False unpins the conversation."),
  })
  .strict();

export const pinThreadResponseSchema = z
  .object({
    pinnedAt: z
      .string()
      .datetime()
      .nullable()
      .describe("Null when the conversation is not pinned."),
  })
  .strict();

export type PinThreadBody = z.infer<typeof pinThreadBodySchema>;
export type PinThreadResponse = z.infer<typeof pinThreadResponseSchema>;

export const reorderPinnedThreadsBodySchema = z
  .object({
    threadIds: z
      .array(z.string().min(1))
      .min(1)
      .max(500)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "Each Conversation can appear once.",
      }),
  })
  .strict();

export const reorderPinnedThreadsResponseSchema = z
  .object({
    threadIds: z.array(z.string()),
  })
  .strict();

export type ReorderPinnedThreadsBody = z.infer<
  typeof reorderPinnedThreadsBodySchema
>;
export type ReorderPinnedThreadsResponse = z.infer<
  typeof reorderPinnedThreadsResponseSchema
>;
