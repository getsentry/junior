import { getHeaderString } from "@/chat/slack/client";
import { SlackActionError } from "@/chat/slack-format/action-error";

export function getSlackApiErrorCode(error: unknown): string | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }

  const candidate = error as {
    code?: unknown;
    data?: { error?: unknown };
  };

  if (
    typeof candidate.data?.error === "string" &&
    candidate.data.error.trim().length > 0
  ) {
    return candidate.data.error;
  }
  if (typeof candidate.code === "string" && candidate.code.trim().length > 0) {
    return candidate.code;
  }

  return undefined;
}

export function getSlackErrorObservabilityAttributes(
  error: unknown,
): Record<string, string | number> {
  if (!error || typeof error !== "object") {
    return {};
  }

  const candidate = error as {
    code?: unknown;
    data?: { error?: unknown };
    headers?: unknown;
    statusCode?: unknown;
  };

  const attributes: Record<string, string | number> = {};
  if (typeof candidate.code === "string" && candidate.code.trim().length > 0) {
    attributes["app.slack.error_code"] = candidate.code;
  }
  if (
    typeof candidate.data?.error === "string" &&
    candidate.data.error.trim().length > 0
  ) {
    attributes["app.slack.api_error"] = candidate.data.error;
  }
  const requestId = getHeaderString(candidate.headers, "x-slack-req-id");
  if (requestId) {
    attributes["app.slack.request_id"] = requestId;
  }
  if (
    typeof candidate.statusCode === "number" &&
    Number.isFinite(candidate.statusCode)
  ) {
    attributes["http.response.status_code"] = candidate.statusCode;
  }

  return attributes;
}

const TRANSIENT_SLACK_API_ERRORS = new Set([
  "fatal_error",
  "internal_error",
  "rate_limited",
  "ratelimited",
  "request_timeout",
  "service_unavailable",
]);

export function isRetryableSlackPostError(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return true;
  }

  const candidate = error as {
    data?: { error?: unknown };
    statusCode?: unknown;
  };
  if (typeof candidate.statusCode === "number") {
    if (candidate.statusCode === 429 || candidate.statusCode >= 500) {
      return true;
    }
    if (candidate.statusCode >= 400) {
      return false;
    }
  }

  const apiError =
    error instanceof SlackActionError
      ? error.apiError
      : typeof candidate.data?.error === "string"
        ? candidate.data.error
        : undefined;
  if (apiError) {
    return TRANSIENT_SLACK_API_ERRORS.has(apiError);
  }

  if (error instanceof SlackActionError) {
    return error.code === "rate_limited" || error.code === "internal_error";
  }

  return true;
}

export function isSlackTitlePermissionError(error: unknown): boolean {
  const code = getSlackApiErrorCode(error);
  return (
    code === "no_permission" ||
    code === "missing_scope" ||
    code === "not_allowed_token_type"
  );
}
