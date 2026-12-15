import type {
  SandboxEgressAuthRequiredSignal,
  SandboxEgressPermissionDeniedSignal,
} from "@/chat/sandbox/egress/session";
import { makeStructuredToolOutput } from "@/chat/tool-support/structured-result";

export interface SandboxCommandOutcome {
  ok: boolean;
  command: string;
  cwd: string;
  exit_code: number;
  signal: null;
  timed_out: boolean;
  aborted?: boolean;
  stdout: string;
  stderr: string;
  stdout_truncated: boolean;
  stderr_truncated: boolean;
  auth_required?: SandboxEgressAuthRequiredSignal;
  permission_denied?: SandboxEgressPermissionDeniedSignal;
}

/**
 * The model already has the command in its own tool call, and a null or false
 * field says only that nothing happened, so the model text leaves both out.
 * An `auth_required` signal may come from another command that ran at the
 * same time, so the sign-in gate tells the model about it instead.
 */
function modelFields(details: Record<string, unknown>) {
  return Object.fromEntries(
    Object.entries(details).filter(
      ([key, value]) =>
        key !== "command" &&
        key !== "target" &&
        key !== "auth_required" &&
        value !== null &&
        value !== false,
    ),
  );
}

/**
 * Format one shell command outcome as Junior's structured tool result.
 * `details` keeps every field for telemetry and the transcript.
 */
export function formatSandboxCommandResult(params: SandboxCommandOutcome) {
  const details = {
    target: params.command,
    truncated: params.stdout_truncated || params.stderr_truncated,
    command: params.command,
    cwd: params.cwd,
    exit_code: params.exit_code,
    signal: params.signal,
    timed_out: params.timed_out,
    aborted: Boolean(params.aborted),
    stdout: params.stdout,
    stderr: params.stderr,
    stdout_truncated: params.stdout_truncated,
    stderr_truncated: params.stderr_truncated,
    ...(params.auth_required
      ? { auth_required: params.auth_required }
      : undefined),
    ...(params.permission_denied
      ? { permission_denied: params.permission_denied }
      : undefined),
  };
  return { ...makeStructuredToolOutput(modelFields(details)), details };
}
