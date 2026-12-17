import { REPORT_BLOCKED_TOOL_NAME } from "@/chat/child-agents/blocked-report";
import { REPLY_TOOL_NAME } from "@/chat/turn-answer";
import { NO_REPLY_TOOL_NAME } from "@/chat/no-reply";

const EXCLUSIVE_TOOL_NAMES = [
  "switchWorkspace",
  REPLY_TOOL_NAME,
  REPORT_BLOCKED_TOOL_NAME,
  NO_REPLY_TOOL_NAME,
] as const;

export function exclusiveToolName(
  toolCalls: ReadonlyArray<{ name: string }>,
): string | undefined {
  for (const name of EXCLUSIVE_TOOL_NAMES) {
    if (toolCalls.some((call) => call.name === name)) {
      return name;
    }
  }
  return undefined;
}
