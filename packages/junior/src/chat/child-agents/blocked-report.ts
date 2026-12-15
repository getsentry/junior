import * as z from "zod";
import {
  isToolResultError,
  isToolResultMessage,
  normalizeToolNameFromResult,
} from "@/chat/pi/transcript";

export const REPORT_BLOCKED_TOOL_NAME = "reportBlocked";

const blockedReportSchema = z.object({
  missing: z.string().trim().min(1),
});

export type BlockedReport = z.output<typeof blockedReportSchema>;

export function readBlockedReport(
  messages: readonly unknown[],
): BlockedReport | undefined {
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index];
    if (
      !isToolResultMessage(message) ||
      isToolResultError(message) ||
      normalizeToolNameFromResult(message) !== REPORT_BLOCKED_TOOL_NAME
    ) {
      continue;
    }
    const parsed = blockedReportSchema.safeParse(message.details);
    if (parsed.success) {
      return parsed.data;
    }
  }
  return undefined;
}
