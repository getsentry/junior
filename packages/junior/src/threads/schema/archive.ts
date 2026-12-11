import * as z from "zod";

/** One Conversation to archive or restore. */
const archiveThreadTargetSchema = z
  .object({
    threadId: z
      .string()
      .min(1)
      .describe(
        "Conversation id from searchConversations or createConversation.",
      ),
    /** Deprecated: use `threadId`. */
    conversationId: z
      .string()
      .min(1)
      .describe(
        "Conversation id from searchConversations or createConversation.",
      )
      .optional()
      .meta({ deprecated: true }),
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
export const archiveThreadsBodySchema = z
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
    threads: z
      .array(archiveThreadTargetSchema)
      .min(1)
      .max(50)
      .optional()
      .describe(
        "The conversations to change, in order. The first one that fails stops the request, and the ones before it stay changed.",
      ),
    /** Deprecated: use `threads`. */
    conversations: z
      .array(archiveThreadTargetSchema)
      .optional()
      .meta({ deprecated: true, description: "Deprecated: use `threads`." }),
    filter: z
      .literal("done")
      .optional()
      .describe(
        "`done` archives all of your conversations whose work is done and that stayed quiet for your auto-archive wait time. It skips conversations that anyone pinned or turned auto-archive off for, and conversations that wait on a person.",
      ),
  })
  .strict()
  .refine(
    (body) => (body.threads === undefined) !== (body.filter === undefined),
    { message: "Pass `conversations` or `filter`, not both." },
  )
  .refine((body) => body.archived || body.filter === undefined, {
    message: "A restore takes `conversations`, not `filter`.",
  });

const archivedThreadSchema = z
  .object({
    threadId: z.string(),
    /** Deprecated: use `threadId`. */
    conversationId: z.string().optional().meta({ deprecated: true }),
    archivedAt: z
      .string()
      .datetime()
      .nullable()
      .describe("Null when the conversation is not archived."),
  })
  .strict();

export const archiveThreadsResponseSchema = z
  .object({
    threads: z
      .array(archivedThreadSchema)
      .describe("Each conversation that this request changed."),
    /** Deprecated: use `threads`. */
    conversations: z
      .array(archivedThreadSchema)
      .optional()
      .meta({ deprecated: true }),
  })
  .strict();

/** Viewer's auto-archive choice for one conversation. */
export const threadAutoArchiveSchema = z
  .object({
    autoArchive: z
      .boolean()
      .describe(
        "True lets auto-archive archive the conversation for everyone after its work is done. False keeps it from auto-archive for everyone.",
      ),
  })
  .strict();

export type ArchiveThreadsBody = z.input<typeof archiveThreadsBodySchema>;
export type ArchiveThreadsResponse = z.infer<
  typeof archiveThreadsResponseSchema
>;
export type ThreadAutoArchive = z.infer<typeof threadAutoArchiveSchema>;
