import * as z from "zod";
import { decodePageCursor, encodePageCursor } from "@/operations/page-cursor";

const threadFeedCursorSchema = z
  .object({
    at: z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{6}Z$/),
    threadId: z.string().min(1),
  })
  .strict();

export type ThreadFeedCursor = z.infer<typeof threadFeedCursorSchema>;

export function encodeThreadFeedCursor(cursor: ThreadFeedCursor): string {
  return encodePageCursor(threadFeedCursorSchema, cursor);
}

export function decodeThreadFeedCursor(value: string): ThreadFeedCursor {
  return decodePageCursor(
    threadFeedCursorSchema,
    value,
    "Invalid conversation feed cursor.",
  );
}
