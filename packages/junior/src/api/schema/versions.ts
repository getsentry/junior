import * as z from "zod";

/** The most Conversations that one versions read gives tokens for. */
export const VERSIONS_THREAD_LIMIT = 50;

export const versionsQuerySchema = z
  .object({
    /**
     * The Conversations on screen, comma separated. Their tokens come back
     * in `conversationDetails`.
     */
    threadIds: z
      .string()
      .default("")
      .transform((value) => [...new Set(value.split(",").filter(Boolean))])
      .pipe(z.array(z.string().min(1).max(200)).max(VERSIONS_THREAD_LIMIT)),
    /** Deprecated: use `threadIds`. */
    conversationIds: z
      .string()
      .default("")
      .transform((value) => [...new Set(value.split(",").filter(Boolean))])
      .pipe(z.array(z.string().min(1).max(200)).max(VERSIONS_THREAD_LIMIT))
      .optional()
      .meta({ deprecated: true }),
  })
  .strict();

/**
 * Opaque change tokens for the dashboard reads that refresh by themselves.
 * A token changes when the read it covers can change. Compare a token only
 * with an earlier token of the same field.
 */
export const versionsSchema = z
  .object({
    /**
     * Tree token of each requested Conversation by id, the same value as
     * its detail report's `CONVERSATION_VERSION_HEADER`. A Conversation
     * that does not exist has no entry.
     */
    threadDetails: z.record(z.string(), z.string().min(1)),
    /** Deprecated: use `threadDetails`. */
    conversationDetails: z
      .record(z.string(), z.string().min(1))
      .optional()
      .meta({ deprecated: true }),
    /**
     * The viewer's Conversation feed. It lists a short token for each
     * feed-row input as `name:token`, separated by spaces, so the dashboard
     * can record which inputs moved it.
     */
    threads: z.string().min(1),
    /** Deprecated: use `threads`. */
    conversations: z.string().min(1).optional().meta({ deprecated: true }),
    /** Open Inbox items that need the viewer. */
    inboxItems: z.string().min(1),
    /** The viewer's rolling model spend. */
    spend: z.string().min(1),
  })
  .strict();

export type Versions = z.output<typeof versionsSchema>;
