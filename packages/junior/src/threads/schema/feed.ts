import * as z from "zod";
import { threadSummaryReportSchema, type ThreadSummaryReport } from "./thread";

const threadFeedIncludeSchema = z.enum(["links", "media"]);

export type ThreadFeedInclude = z.infer<typeof threadFeedIncludeSchema>;

export const threadFeedQuerySchema = z
  .object({
    actorEmail: z
      .string()
      .trim()
      .email()
      .transform((value) => value.toLowerCase())
      .optional(),
    codeRepositoryId: z.string().uuid().optional(),
    cursor: z.string().min(1).max(500).optional(),
    include: z
      .string()
      .default("")
      .transform((value) => [...new Set(value.split(",").filter(Boolean))])
      .pipe(z.array(threadFeedIncludeSchema)),
    q: z.string().trim().max(200).optional(),
    spaceId: z.string().uuid().optional(),
    status: z.enum(["active", "archived"]).default("active"),
  })
  .strict();

export const THREAD_FEED_MEDIA_LIMIT = 3;

export const threadFeedMediaSchema = z
  .object({
    contentType: z.string(),
    filename: z.string(),
    id: z.string().min(1),
  })
  .strict();

export type ThreadFeedMedia = z.infer<typeof threadFeedMediaSchema>;

export const THREAD_FEED_LINK_LIMIT = 3;

export const THREAD_FEED_THREAD_LIMIT = 100;

export const THREAD_FEED_WAITING_LIMIT = 50;

export type ThreadFeedItem = ThreadSummaryReport & {
  links?: string[] | undefined;
  media?: ThreadFeedMedia[] | undefined;
  omittedThreadCount?: number | undefined;
  threads?: ThreadFeedItem[] | undefined;
};

const threadFeedItemSchema: z.ZodType<ThreadFeedItem> =
  threadSummaryReportSchema.extend({
    links: z.array(z.url()).max(THREAD_FEED_LINK_LIMIT).optional(),
    media: z
      .array(threadFeedMediaSchema)
      .max(THREAD_FEED_MEDIA_LIMIT)
      .optional(),
    omittedThreadCount: z.number().int().positive().optional(),
    threads: z.lazy(() => z.array(threadFeedItemSchema)).optional(),
  });

export const threadFeedSchema = z
  .object({
    threads: z.array(threadFeedItemSchema),
    source: z.literal("conversation_index"),
    generatedAt: z.string(),
    nextCursor: z.string().optional(),
    waitingRowsTruncated: z.literal(true).optional(),
  })
  .strict();

export type ThreadFeed = z.infer<typeof threadFeedSchema>;
