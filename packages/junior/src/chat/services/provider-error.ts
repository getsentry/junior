/**
 * Normalize failures at the model-provider boundary.
 *
 * Junior owns stable failure kinds, safe user copy, and telemetry fields. Pi
 * remains the source of truth for retrying assistant error messages.
 */

export type ProviderErrorKind =
  | "auth"
  | "permission"
  | "rate_limit"
  | "capacity"
  | "timeout"
  | "network"
  | "server"
  | "invalid_request"
  | "invalid_response"
  | "quota"
  | "content_policy"
  | "unknown";

interface ProviderErrorOptions {
  kind?: ProviderErrorKind;
  modelId?: string;
  /** Pi's decision for an assistant error; explicit terminal kinds still win. */
  retryable?: boolean;
}

interface ProviderErrorDetails {
  cause?: unknown;
  kind: ProviderErrorKind;
  modelId?: string | undefined;
  retryable: boolean;
  retryAfterMs?: number | undefined;
  status?: number | undefined;
}

/** Structured failure produced at an AI provider boundary. */
export class ProviderError extends Error {
  readonly code = "provider_error";
  readonly kind: ProviderErrorKind;
  readonly modelId?: string | undefined;
  readonly retryable: boolean;
  readonly retryAfterMs?: number | undefined;
  readonly status?: number | undefined;

  constructor(details: ProviderErrorDetails) {
    super(
      `AI provider error: ${details.kind}`,
      details.cause !== undefined ? { cause: details.cause } : {},
    );
    this.name = "ProviderError";
    this.kind = details.kind;
    this.modelId = details.modelId;
    this.retryable = details.retryable;
    this.retryAfterMs = details.retryAfterMs;
    this.status = details.status;
  }
}

type ProviderErrorFields = Error & {
  cause?: unknown;
  code?: unknown;
  response?: { headers?: unknown };
  responseHeaders?: unknown;
  status?: unknown;
  statusCode?: unknown;
};

const NETWORK_ERROR_CODES = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "ENOTFOUND",
  "EAI_AGAIN",
]);

const TIMEOUT_ERROR_CODES = new Set([
  "ETIMEDOUT",
  "ECONNABORTED",
  "ESOCKETTIMEDOUT",
]);

// Provider and SDK text changes without notice. These patterns only select
// retry behavior and more specific user copy. An unmatched provider failure
// stays a ProviderError and gets generic provider copy. Never show raw text.
const CONTENT_POLICY_PATTERN =
  /\b(?:content|safety|usage)[ _-]?policy\b|\b(?:content|safety) (?:filter|violation)\b|\bmoderation (?:blocked|rejected|refused)\b/i;
const QUOTA_PATTERN =
  /insufficient.?quota|quota exceeded|usage limit|available balance|out of budget|billing (?:limit|quota|error)|payment required/i;
const AUTH_PATTERN =
  /unauthenticated|invalid.?api.?key|no api key|authentication (?:failed|error|required)|(?:invalid|missing|expired|revoked).{0,24}\bcredentials?\b|\bcredentials?\b.{0,24}(?:invalid|missing|expired|revoked)|\bno\b.{0,16}\bcredentials?\b/i;
const PERMISSION_PATTERN =
  /permission denied|forbidden|not authorized|authorization (?:failed|required|denied)/i;
const INVALID_REQUEST_PATTERN =
  /context.?length|context.?window|validation (?:error|failed)|bad request|unsupported model|invalid model|unknown (?:ai gateway )?model|mismatched api/i;
const CAPACITY_PATTERN = /overloaded|at capacity|capacity exceeded/i;
const TIMEOUT_PATTERN = /timed? out|timeout|gateway timeout/i;
const NETWORK_PATTERN =
  /network.?error|connection (?:error|refused|lost|closed)|fetch failed|cannot connect to api|socket (?:hang up|closed)|stream ended before/i;
const SERVER_PATTERN =
  /service(?: temporarily)?[ _-]?unavailable|server.?error|internal.?error|bad gateway|upstream (?:request )?failed/i;
const TERMINAL_KINDS = new Set<ProviderErrorKind>([
  "auth",
  "permission",
  "invalid_request",
  "invalid_response",
  "quota",
  "content_policy",
]);
const RETRYABLE_KINDS = new Set<ProviderErrorKind>([
  "rate_limit",
  "capacity",
  "timeout",
  "network",
  "server",
]);

function providerMessage(error: unknown): string {
  return (error instanceof Error ? error.message : String(error)).trim();
}

const PROVIDER_ERROR_SUMMARY_MAX_CHARS = 240;

/** Short provider-boundary text for telemetry. Drop trailing JSON bodies. */
function summarizeProviderErrorMessage(message: string): string | undefined {
  const normalized = message.trim().replace(/\s+/g, " ");
  if (!normalized) return undefined;

  // Gateway errors often look like `503 {"error":...}`. Keep the lead text.
  const jsonStart = normalized.indexOf("{");
  const summary = (
    jsonStart >= 0 ? normalized.slice(0, jsonStart) : normalized
  ).trim();
  if (!summary) return undefined;
  return summary.length > PROVIDER_ERROR_SUMMARY_MAX_CHARS
    ? `${summary.slice(0, PROVIDER_ERROR_SUMMARY_MAX_CHARS)}...`
    : summary;
}

function extractTransportKind(
  error: unknown,
  depth = 0,
): ProviderErrorKind | undefined {
  if (!(error instanceof Error) || depth > 4) return undefined;

  const providerError = error as ProviderErrorFields;
  const code =
    typeof providerError.code === "string"
      ? providerError.code.toUpperCase()
      : undefined;
  if (code && TIMEOUT_ERROR_CODES.has(code)) return "timeout";
  if (code && NETWORK_ERROR_CODES.has(code)) return "network";
  // AI Gateway reports a failed fetch as a 500 response error. Only its
  // cause, the SDK call error, says that no response came back.
  if (depth > 0 && NETWORK_PATTERN.test(providerError.message)) {
    return "network";
  }
  return extractTransportKind(providerError.cause, depth + 1);
}

function extractStatus(error: unknown, message: string): number | undefined {
  if (error instanceof Error) {
    const providerError = error as ProviderErrorFields;
    if (typeof providerError.status === "number") return providerError.status;
    if (typeof providerError.statusCode === "number")
      return providerError.statusCode;
  }

  const match = message.match(
    /^(?:Error:\s*)?([45]\d\d)\b|\bstatus(?:Code)?["'=:\s]+([45]\d\d)\b/i,
  );
  const status = match?.[1] ?? match?.[2];
  return status ? Number(status) : undefined;
}

function extractRetryAfterMs(
  error: unknown,
  message: string,
): number | undefined {
  const headers =
    error instanceof Error
      ? ((error as ProviderErrorFields).responseHeaders ??
        (error as ProviderErrorFields).response?.headers)
      : undefined;
  const retryAfter =
    headers instanceof Headers
      ? headers.get("retry-after")
      : headers && typeof headers === "object"
        ? Object.entries(headers as Record<string, unknown>).find(
            ([name]) => name.toLowerCase() === "retry-after",
          )?.[1]
        : undefined;
  const raw =
    typeof retryAfter === "string" || typeof retryAfter === "number"
      ? String(retryAfter)
      : message.match(/"retry-after"\s*:\s*"?([^",}]+)"?/i)?.[1];
  if (!raw) return undefined;

  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1_000;
  const date = Date.parse(raw);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

/** Classify stable provider signals without copying Pi's retry vocabulary. */
function classifyProviderError(
  status: number | undefined,
  message: string,
  transportKind: ProviderErrorKind | undefined,
): ProviderErrorKind {
  if (CONTENT_POLICY_PATTERN.test(message)) return "content_policy";
  if (QUOTA_PATTERN.test(message)) return "quota";
  if (status === 401 || AUTH_PATTERN.test(message)) return "auth";
  if (status === 403 || PERMISSION_PATTERN.test(message)) return "permission";
  if (INVALID_REQUEST_PATTERN.test(message)) return "invalid_request";
  if (status === 429 || /rate.?limit|too many requests/i.test(message)) {
    return "rate_limit";
  }
  if (status === 408) return "timeout";
  if (CAPACITY_PATTERN.test(message)) return "capacity";
  if (transportKind === "timeout" || TIMEOUT_PATTERN.test(message))
    return "timeout";
  if (transportKind === "network" || NETWORK_PATTERN.test(message))
    return "network";
  if ((status !== undefined && status >= 500) || SERVER_PATTERN.test(message)) {
    return "server";
  }
  if (status !== undefined && status >= 400) {
    return "invalid_request";
  }
  return "unknown";
}

/**
 * The AI SDK retries a call and then throws `AI_RetryError`. The error of
 * its last attempt has the status and the transport cause.
 */
function lastAttemptError(error: unknown): unknown {
  return error instanceof Error &&
    error.name === "AI_RetryError" &&
    "lastError" in error
    ? error.lastError
    : error;
}

/** Normalize SDK, Gateway, and Pi failures into one provider error contract. */
export function createProviderError(
  error: unknown,
  options: ProviderErrorOptions = {},
): ProviderError {
  if (error instanceof ProviderError) return error;

  const message = providerMessage(error);
  const attempt = lastAttemptError(error);
  const status = extractStatus(attempt, message);
  const kind =
    options.kind ??
    classifyProviderError(status, message, extractTransportKind(attempt));
  const retryable =
    !TERMINAL_KINDS.has(kind) &&
    (options.retryable ?? RETRYABLE_KINDS.has(kind));
  return new ProviderError({
    cause: error,
    kind,
    modelId: options.modelId,
    retryable,
    retryAfterMs: extractRetryAfterMs(attempt, message),
    status,
  });
}

// An upstream that lacks the inline-tools beta rejects the request with a
// 400 `invalid_request_error`: either the beta header or a tool change block.
const TOOL_CHANGE_BLOCK_REJECTED =
  /Input tag '(?:tool_addition|tool_removal)'.*does not match any of the expected tags/s;
const INLINE_TOOLS_BETA_REJECTED =
  /inline-tools-\d{4}-\d{2}-\d{2}.*\b(?:anthropic-beta|unknown|unsupported|not supported)\b|\b(?:unknown|unsupported|invalid) beta\b.*inline-tools-\d{4}-\d{2}-\d{2}/is;

/** Return whether a provider rejected native tool changes in a request. */
export function isNativeToolChangesRejection(errorMessage: string): boolean {
  return (
    extractStatus(undefined, errorMessage) === 400 &&
    errorMessage.includes("invalid_request_error") &&
    (TOOL_CHANGE_BLOCK_REJECTED.test(errorMessage) ||
      INLINE_TOOLS_BETA_REJECTED.test(errorMessage))
  );
}

// Anthropic ends a refused stream with stop reason `refusal` or `sensitive`,
// for example when its cyber safeguards flag a message. Pi maps both to an
// error and keeps the provider reason in `rawStopReason`.
const REFUSAL_STOP_REASONS = new Set(["refusal", "sensitive"]);

/** Return whether the provider refused to answer a Pi assistant message. */
export function isProviderRefusal(message: {
  rawStopReason?: string | undefined;
}): boolean {
  return (
    message.rawStopReason !== undefined &&
    REFUSAL_STOP_REASONS.has(message.rawStopReason)
  );
}

/** Normalize a failed Pi assistant message. A provider refusal is a content policy block. */
export function createAssistantProviderError(
  message: { errorMessage?: string; rawStopReason?: string | undefined },
  options: ProviderErrorOptions = {},
): ProviderError {
  return createProviderError(message.errorMessage ?? "", {
    ...options,
    ...(isProviderRefusal(message) ? { kind: "content_policy" } : undefined),
  });
}

/** Return whether a provider-boundary error should be retried. */
export function isProviderRetryError(error: unknown): error is ProviderError {
  return error instanceof ProviderError && error.retryable;
}

/** Find the provider failure preserved inside a domain error cause chain. */
export function findProviderError(error: unknown): ProviderError | undefined {
  const visited = new Set<unknown>();
  let current = error;
  while (current instanceof Error && !visited.has(current)) {
    if (current instanceof ProviderError) {
      return current;
    }
    visited.add(current);
    current = current.cause;
  }
  return undefined;
}

// AI Gateway model IDs start with the vendor, such as `openai/gpt-6-luna`.
const PROVIDER_NAMES: Record<string, string> = {
  anthropic: "Anthropic",
  google: "Google",
  openai: "OpenAI",
  xai: "xAI",
};

/**
 * Name the failing model for user copy, such as `OpenAI (gpt-6-luna)`. A
 * model that serves another step, such as action review, says so, because
 * the person did not pick it.
 */
function providerSubject(
  modelId: string | undefined,
  purpose: string | undefined,
): string {
  const slash = modelId?.indexOf("/") ?? -1;
  if (!modelId || slash <= 0) {
    return purpose
      ? `The model provider used for ${purpose}`
      : "The model provider";
  }
  const vendor = modelId.slice(0, slash);
  const model = modelId.slice(slash + 1);
  const details = purpose ? `${model}, used for ${purpose}` : model;
  return `${PROVIDER_NAMES[vendor] ?? vendor} (${details})`;
}

const UPSTREAM =
  "This is an upstream provider problem, not something you did. Please try again shortly.";

const PROVIDER_ERROR_MESSAGES = {
  capacity: (subject) => `${subject} is at capacity right now. ${UPSTREAM}`,
  rate_limit: (subject) =>
    `${subject} is rate-limiting requests right now. Please try again shortly.`,
  timeout: (subject) => `${subject} is timing out right now. ${UPSTREAM}`,
  network: (subject) => `${subject} cannot be reached right now. ${UPSTREAM}`,
  server: (subject) => `${subject} is returning errors right now. ${UPSTREAM}`,
  auth: (subject) =>
    `${subject} rejected the configured credentials. This needs an administrator or configuration fix.`,
  permission: (subject) =>
    `${subject} denied access to this model or request. Ask an administrator to check model access, organization policy, and region availability.`,
  quota: (subject) =>
    `${subject} reports that the usage quota is exhausted. This needs an administrator or billing configuration fix.`,
  content_policy: (subject) =>
    `${subject} blocked this request under its content policy. Please revise the request and try again.`,
  invalid_request: (subject) =>
    `${subject} rejected this request as invalid. Please revise the request or ask an administrator to check the model configuration.`,
  invalid_response: (subject) =>
    `${subject} returned an invalid response. ${UPSTREAM}`,
  unknown: (subject) => `${subject} returned an error. ${UPSTREAM}`,
} satisfies Record<ProviderErrorKind, (subject: string) => string>;

/**
 * Return stable, sanitized copy suitable for a terminal user response. It
 * names the provider and model, and `purpose` names the step that the model
 * serves when it is not the agent model.
 */
export function getProviderErrorUserMessage(
  error: ProviderError,
  options: { purpose?: string } = {},
): string {
  const subject = providerSubject(error.modelId, options.purpose);
  if (error.kind === "rate_limit" && error.retryAfterMs) {
    const seconds = Math.max(1, Math.ceil(error.retryAfterMs / 1_000));
    return `${subject} is rate-limiting requests right now. Please try again in about ${seconds} seconds.`;
  }
  return PROVIDER_ERROR_MESSAGES[error.kind](subject);
}

/** Return safe structured fields for terminal failure telemetry. */
export function getProviderErrorAttributes(
  error: ProviderError,
): Record<string, unknown> {
  const cause = error.cause;
  const causeMessage =
    cause instanceof Error
      ? cause.message
      : typeof cause === "string"
        ? cause
        : undefined;
  const summary = causeMessage
    ? summarizeProviderErrorMessage(causeMessage)
    : undefined;
  return {
    "app.ai.provider_error.kind": error.kind,
    "app.ai.provider_error.retryable": error.retryable,
    ...(error.status !== undefined
      ? { "app.ai.provider_error.status": error.status }
      : undefined),
    ...(error.retryAfterMs !== undefined
      ? { "app.ai.provider_error.retry_after_ms": error.retryAfterMs }
      : undefined),
    ...(summary ? { "app.ai.provider_error.summary": summary } : undefined),
    ...(error.modelId ? { "gen_ai.request.model": error.modelId } : undefined),
  };
}
