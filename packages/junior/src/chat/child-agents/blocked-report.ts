import * as z from "zod";

export const REPORT_BLOCKED_TOOL_NAME = "reportBlocked";

const blockedReportSchema = z.object({
  missing: z.string().trim().min(1),
});

export type BlockedReport = z.output<typeof blockedReportSchema>;
