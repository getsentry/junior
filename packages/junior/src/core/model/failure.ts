import type { AssistantMessage } from "@earendil-works/pi-ai";
import * as z from "zod";

export type ModelFailureKind =
  | "auth"
  | "permission"
  | "quota"
  | "rate_limit"
  | "capacity"
  | "timeout"
  | "network"
  | "server"
  | "invalid_request"
  | "invalid_response"
  | "content_policy"
  | "cut_off_output"
  | "empty_output"
  | "unknown";

export type ModelFailure = {
  kind: ModelFailureKind;
  retryable: boolean;
  status?: number;
  providerType?: string;
  retryAfterMs?: number;
  message: string;
};

export type RequestObservation = {
  errorResponse?: {
    status: number;
    retryAfterMs?: number;
    errorType?: string;
    errorMessage?: string;
  };
  transportError?: string;
};

const RETRYABLE_KINDS = new Set<ModelFailureKind>([
  "rate_limit",
  "capacity",
  "timeout",
  "network",
  "server",
]);

const KIND_BY_ERROR_TYPE: Readonly<Record<string, ModelFailureKind>> = {
  invalid_request_error: "invalid_request",
  authentication_error: "auth",
  billing_error: "quota",
  permission_error: "permission",
  not_found_error: "invalid_request",
  request_too_large: "invalid_request",
  rate_limit_error: "rate_limit",
  api_error: "server",
  timeout_error: "timeout",
  overloaded_error: "capacity",
};

const REFUSAL_STOP_REASONS = new Set(["refusal", "sensitive"]);

const MESSAGE_MAX_CHARS = 240;

export const providerErrorBodySchema = z.object({
  error: z.object({
    type: z.string().optional(),
    message: z.string().optional(),
  }),
});

function kindForStatus(status: number): ModelFailureKind {
  if (status === 401) return "auth";
  if (status === 402) return "quota";
  if (status === 403) return "permission";
  if (status === 408 || status === 504) return "timeout";
  if (status === 429) return "rate_limit";
  if (status === 529) return "capacity";
  if (status >= 500) return "server";
  if (status >= 400) return "invalid_request";
  return "unknown";
}

function kindForTransportError(name: string): ModelFailureKind {
  return name === "TimeoutError" ? "timeout" : "network";
}

function streamErrorBody(reply: AssistantMessage) {
  if (!reply.errorMessage?.startsWith("{")) {
    return undefined;
  }
  try {
    const parsed = providerErrorBodySchema.safeParse(
      JSON.parse(reply.errorMessage),
    );
    return parsed.success ? parsed.data.error : undefined;
  } catch {
    return undefined;
  }
}

function shorten(text: string): string {
  const normalized = text.trim().replace(/\s+/g, " ");
  return normalized.length > MESSAGE_MAX_CHARS
    ? `${normalized.slice(0, MESSAGE_MAX_CHARS - 1)}…`
    : normalized;
}

export function classifyFailure(
  observed: RequestObservation,
  reply: AssistantMessage,
): ModelFailure {
  const response = observed.errorResponse;
  const streamError = response ? undefined : streamErrorBody(reply);
  const providerType = response?.errorType ?? streamError?.type;
  const kind: ModelFailureKind =
    reply.rawStopReason && REFUSAL_STOP_REASONS.has(reply.rawStopReason)
      ? "content_policy"
      : ((providerType ? KIND_BY_ERROR_TYPE[providerType] : undefined) ??
        (response ? kindForStatus(response.status) : undefined) ??
        (observed.transportError
          ? kindForTransportError(observed.transportError)
          : "unknown"));
  const message =
    response?.errorMessage ??
    streamError?.message ??
    reply.errorMessage ??
    `Model request ended with ${reply.stopReason}`;
  return {
    kind,
    retryable: RETRYABLE_KINDS.has(kind),
    ...(response ? { status: response.status } : undefined),
    ...(providerType ? { providerType } : undefined),
    ...(response?.retryAfterMs !== undefined
      ? { retryAfterMs: response.retryAfterMs }
      : undefined),
    message: shorten(message),
  };
}

export function retryAfterMs(headers: Headers): number | undefined {
  const milliseconds = Number.parseFloat(headers.get("retry-after-ms") ?? "");
  if (Number.isFinite(milliseconds) && milliseconds >= 0) {
    return milliseconds;
  }
  const value = headers.get("retry-after");
  if (!value) {
    return undefined;
  }
  const seconds = Number.parseFloat(value);
  if (Number.isFinite(seconds) && seconds >= 0) {
    return seconds * 1000;
  }
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

export class ModelRequestError extends Error {
  constructor(failure: ModelFailure) {
    super(`Model request failed: ${failure.kind}`);
    this.name = "ModelRequestError";
  }
}
