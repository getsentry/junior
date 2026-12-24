import type { ToolActionRejectionMarker } from "@/chat/guardian/history";
import type { ToolResultNudge } from "@/chat/tool-runtime/tool-result-nudge";

export const CODEMODE_TOOL_NAME = "codemode";

export type CodeModeErrorKind =
  | "script"
  | "timeout"
  | "memory"
  | "missing_tool"
  | "aborted"
  | "sandbox";

export type CodeModeCallStatus =
  | "ok"
  | "error"
  | "rejected"
  | "interrupted"
  | "not_started";

export const CODE_MODE_CALL_STATUS_TEXT: Record<CodeModeCallStatus, string> = {
  ok: "ok",
  error: "failed",
  rejected: "rejected by action review",
  interrupted: "interrupted, outcome unknown",
  not_started: "not started",
};

export function codeModeAttemptId(toolCallId: string): string {
  return toolCallId.replace(/\/c\d+$/, "");
}

export interface CodeModeCall {
  id: string;
  toolName: string;
  status: CodeModeCallStatus;
  error?: string;
  guardianActionRejection?: ToolActionRejectionMarker | undefined;
  nudges?: ToolResultNudge[];
}

export interface CodeModeResult {
  ok: boolean;
  value?: unknown;
  error?: { kind: CodeModeErrorKind; message: string };
  output: string;
  calls: CodeModeCall[];
}
