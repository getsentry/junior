import * as z from "zod";

/**
 * The status of one Conversation's own work, or the roll-up of a tree. See
 * `design/conversation-status.md`.
 */
export const threadReportStatusSchema = z.enum([
  "working",
  "needs_input",
  "failed",
  "stopped",
  "idle",
  "done",
]);

export type ThreadReportStatus = z.infer<typeof threadReportStatusSchema>;
