import * as z from "zod";
import { decodePageCursor, encodePageCursor } from "@/operations/page-cursor";

const threadFeedCursorSchema = z
  .object({
    at: z.iso.datetime({ precision: 6 }),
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
