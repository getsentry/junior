import * as z from "zod";

/** One Conversation to archive or restore. */
const archiveConversationTargetSchema = z
  .object({
    conversationId: z
      .string()
      .min(1)
      .describe(
        "Conversation id from searchConversations or createConversation.",
      ),
    lastSeenAt: z
      .string()
      .datetime()
      .describe(
        "`lastSeenAt` from searchConversations or getConversation. The archive fails when the conversation has newer activity.",
      ),
  })
  .strict();

/**
 * Archive or restore the listed Conversations, or archive every done
 * Conversation of the viewer. `applyToChildren` applies to a child only:
 * archive refuses while a descendant is unarchived unless it is true, and
 * restore also restores the descendants archived with the child when it is
 * true.
 */
export const archiveConversationsBodySchema = z
  .object({
    archived: z
      .boolean()
      .default(true)
      .describe(
        "False restores the listed conversations. A restore takes `conversations`, not `filter`.",
      ),
    applyToChildren: z
      .boolean()
      .optional()
      .describe(
        "On archive, true also archives every child of each listed conversation at any depth; without it, the archive fails while any of its children is not archived. On restore, true also restores the children that were archived with it.",
      ),
    conversations: z
      .array(archiveConversationTargetSchema)
      .min(1)
      .max(50)
      .optional()
      .describe(
        "The conversations to change, in order. The first one that fails stops the request, and the ones before it stay changed.",
      ),
    filter: z
      .literal("done")
      .optional()
      .describe(
        "`done` archives all of your conversations whose work is done and that stayed quiet for your auto-archive wait time. It skips conversations that anyone pinned or turned auto-archive off for, and conversations that wait on a person.",
      ),
  })
  .strict()
  .refine(
    (body) =>
      (body.conversations === undefined) !== (body.filter === undefined),
    { message: "Pass `conversations` or `filter`, not both." },
  )
  .refine((body) => body.archived || body.filter === undefined, {
    message: "A restore takes `conversations`, not `filter`.",
  });

export const archiveConversationsResponseSchema = z
  .object({
    conversations: z
      .array(
        z
          .object({
            conversationId: z.string(),
            archivedAt: z
              .string()
              .datetime()
              .nullable()
              .describe("Null when the conversation is not archived."),
          })
          .strict(),
      )
      .describe("Each conversation that this request changed."),
  })
  .strict();

/** Viewer's auto-archive choice for one conversation. */
export const conversationAutoArchiveSchema = z
  .object({
    autoArchive: z
      .boolean()
      .describe(
        "True lets auto-archive archive the conversation for everyone after its work is done. False keeps it from auto-archive for everyone.",
      ),
  })
  .strict();

export type ArchiveConversationsBody = z.input<
  typeof archiveConversationsBodySchema
>;
export type ArchiveConversationsResponse = z.infer<
  typeof archiveConversationsResponseSchema
>;
export type ConversationAutoArchive = z.infer<
  typeof conversationAutoArchiveSchema
>;
