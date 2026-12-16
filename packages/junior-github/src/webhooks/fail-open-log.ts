import type { PluginLogger } from "@sentry/junior-plugin-api";
import { GitHubRequestError } from "../credential-support.js";

export function logFailOpenFailure(
  log: Pick<PluginLogger, "error" | "warn"> | undefined,
  message: string,
  error: unknown,
  metadata: Record<string, unknown>,
): void {
  const attributes = {
    ...metadata,
    errorType: error instanceof Error ? error.name : "UnknownError",
  };
  if (error instanceof GitHubRequestError && error.status >= 500) {
    log?.warn(message, {
      ...attributes,
      "http.response.status_code": error.status,
    });
    return;
  }
  log?.error(message, attributes, error);
}
