export type CodeModeErrorKind =
  | "script"
  | "timeout"
  | "memory"
  | "missing_tool"
  | "aborted"
  | "sandbox";

export interface CodeModeTelemetry {
  scriptBytes: number;
  callCount: number;
  peakConcurrentCalls: number;
  rejectedCallCount: number;
  batchLimitRejectedCallCount: number;
  redirectedCallCount: number;
  vmStartMs?: number;
  runMs?: number;
  outputBytes: number;
  errorKind?: CodeModeErrorKind;
  missingToolSuggestionCount?: number;
}

export function codeModeSpanAttributes(
  telemetry: CodeModeTelemetry,
): Record<string, number | boolean | string> {
  return {
    "app.codemode.script.bytes": telemetry.scriptBytes,
    "app.codemode.call.count": telemetry.callCount,
    "app.codemode.call.peak_concurrency": telemetry.peakConcurrentCalls,
    "app.codemode.call.rejected_count": telemetry.rejectedCallCount,
    "app.codemode.call.batch_limit_rejected_count":
      telemetry.batchLimitRejectedCallCount,
    "app.codemode.call.redirected_count": telemetry.redirectedCallCount,
    ...(telemetry.vmStartMs !== undefined
      ? { "app.codemode.vm.start_ms": telemetry.vmStartMs }
      : undefined),
    ...(telemetry.runMs !== undefined
      ? { "app.codemode.run_ms": telemetry.runMs }
      : undefined),
    "app.codemode.output.bytes": telemetry.outputBytes,
    ...(telemetry.errorKind
      ? { "app.codemode.error.kind": telemetry.errorKind }
      : undefined),
    ...(telemetry.missingToolSuggestionCount !== undefined
      ? {
          "app.tool_name_miss.suggestion_count":
            telemetry.missingToolSuggestionCount,
        }
      : undefined),
  };
}
