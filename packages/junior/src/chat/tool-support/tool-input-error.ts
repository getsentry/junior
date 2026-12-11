import { PluginToolInputError } from "@sentry/junior-plugin-api";

/** Thrown when a tool fails due to invalid model/user input, not a system error. */
export class ToolInputError extends Error {
  /**
   * Stable snake_case code for telemetry, such as `workspace_name_exists`. It
   * must hold no input or message text.
   */
  readonly reason: string | undefined;

  constructor(message: string, options?: { cause?: unknown; reason?: string }) {
    super(message, options);
    this.name = "ToolInputError";
    this.reason = options?.reason;
  }
}

const TOOL_ERROR_REASON = /^[a-z][a-z0-9_]{0,63}$/;

/**
 * The `app.tool_error.reason` of a failed tool call: the `reason` code of a
 * tool input error, else `unspecified`. It reads `reason` by shape, so an
 * error from another copy of the plugin API package keeps it. A value that is
 * not a code is dropped, so no text leaks.
 */
export function toolErrorReason(error: unknown): string {
  const reason =
    isToolInputError(error) && error instanceof Error && "reason" in error
      ? error.reason
      : undefined;
  return typeof reason === "string" && TOOL_ERROR_REASON.test(reason)
    ? reason
    : "unspecified";
}

/** Whether an error is an expected tool input failure that is not a Sentry exception. */
export function isToolInputError(error: unknown): boolean {
  return (
    error instanceof ToolInputError ||
    error instanceof PluginToolInputError ||
    (error instanceof Error && error.name === "PluginToolInputError")
  );
}
