import * as z from "zod";

/**
 * The status of one Conversation's own work, or the roll-up of a tree. See
 * `design/conversation-status.md`.
 */
export const conversationReportStatusSchema = z.enum([
  "working",
  "needs_input",
  "failed",
  "stopped",
  "idle",
  "done",
]);

export type ConversationReportStatus = z.infer<
  typeof conversationReportStatusSchema
>;
