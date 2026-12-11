import * as z from "zod";
import { decodePageCursor, encodePageCursor } from "@/api/page-cursor";

/**
 * Position after the last row of one feed page. `at` keeps the microseconds
 * that Postgres stores: a cursor cut to milliseconds would skip rows that
 * share the millisecond.
 */
const threadFeedCursorSchema = z
  .object({
    at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
    conversationId: z.string().min(1),
  })
  .strict();

export type ThreadFeedCursor = z.infer<typeof threadFeedCursorSchema>;

/** Encode the feed position after one row for `nextCursor`. */
export function encodeThreadFeedCursor(cursor: ThreadFeedCursor): string {
  return encodePageCursor(threadFeedCursorSchema, cursor);
}

/** Decode a feed `cursor` query value. */
export function decodeThreadFeedCursor(value: string): ThreadFeedCursor {
  return decodePageCursor(
    threadFeedCursorSchema,
    value,
    "Invalid conversation feed cursor.",
  );
}
