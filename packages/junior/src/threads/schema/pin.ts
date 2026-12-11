import * as z from "zod";

/** Pin or unpin one Conversation for the signed-in viewer. */
export const pinThreadBodySchema = z
  .object({
    pinned: z
      .boolean()
      .default(true)
      .describe("False unpins the conversation."),
  })
  .strict();

/** The viewer's pin time after the change, or null when unpinned. */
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

/**
 * The viewer's full Pinned order, first to last. Each pin takes its index as
 * its new place.
 */
export const reorderPinnedThreadsBodySchema = z
  .object({
    threadIds: z
      .array(z.string().min(1))
      .min(1)
      .max(500)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "Each Conversation can appear once.",
      }),
    /** Deprecated: use `threadIds`. */
    conversationIds: z
      .array(z.string().min(1))
      .min(1)
      .max(500)
      .refine((ids) => new Set(ids).size === ids.length, {
        message: "Each Conversation can appear once.",
      })
      .optional()
      .meta({ deprecated: true }),
  })
  .strict();

/** The pinned Conversations that got a new place, in order. */
export const reorderPinnedThreadsResponseSchema = z
  .object({
    threadIds: z.array(z.string()),
    /** Deprecated: use `threadIds`. */
    conversationIds: z.array(z.string()).optional().meta({ deprecated: true }),
  })
  .strict();

export type ReorderPinnedThreadsBody = z.infer<
  typeof reorderPinnedThreadsBodySchema
>;
export type ReorderPinnedThreadsResponse = z.infer<
  typeof reorderPinnedThreadsResponseSchema
>;
