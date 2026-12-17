import { PluginToolInputError } from "@sentry/junior-plugin-api";

export class ToolInputError extends Error {
  readonly reason: string | undefined;

  constructor(message: string, options?: { cause?: unknown; reason?: string }) {
    super(message, options);
    this.name = "ToolInputError";
    this.reason = options?.reason;
  }
}

const TOOL_ERROR_REASON = /^[a-z][a-z0-9_]{0,63}$/;

export function toolErrorReason(error: unknown): string {
  const reason =
    isToolInputError(error) && error instanceof Error && "reason" in error
      ? error.reason
      : undefined;
  return typeof reason === "string" && TOOL_ERROR_REASON.test(reason)
    ? reason
    : "unspecified";
}

export function isToolInputError(error: unknown): boolean {
  return (
    error instanceof ToolInputError ||
    error instanceof PluginToolInputError ||
    (error instanceof Error && error.name === "PluginToolInputError")
  );
}
