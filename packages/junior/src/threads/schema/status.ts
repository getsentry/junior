import * as z from "zod";

export const threadReportStatusSchema = z.enum([
  "working",
  "needs_input",
  "failed",
  "stopped",
  "idle",
  "done",
]);

export type ThreadReportStatus = z.infer<typeof threadReportStatusSchema>;
