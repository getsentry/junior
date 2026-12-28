export type SlackActionErrorCode =
  | "missing_token"
  | "missing_scope"
  | "rate_limited"
  | "feature_unavailable"
  | "canvas_creation_failed"
  | "canvas_editing_failed"
  | "invalid_arguments"
  | "not_found"
  | "not_in_channel"
  | "already_reacted"
  | "no_reaction"
  | "read_only_channel"
  | "internal_error";

export class SlackActionError extends Error {
  code: SlackActionErrorCode;
  apiError?: string | undefined;
  needed?: string | undefined;
  provided?: string | undefined;
  statusCode?: number | undefined;
  requestId?: string | undefined;
  errorData?: string | undefined;
  retryAfterSeconds?: number | undefined;
  detail?: string | undefined;
  detailLine?: number | undefined;
  detailRule?: string | undefined;
  networkCode?: string | undefined;

  constructor(
    message: string,
    code: SlackActionErrorCode,
    options: {
      apiError?: string | undefined;
      needed?: string | undefined;
      provided?: string | undefined;
      statusCode?: number | undefined;
      requestId?: string | undefined;
      errorData?: string | undefined;
      retryAfterSeconds?: number | undefined;
      detail?: string;
      detailLine?: number;
      detailRule?: string;
      networkCode?: string | undefined;
    } = {},
  ) {
    super(message);
    this.name = "SlackActionError";
    this.code = code;
    this.apiError = options.apiError;
    this.needed = options.needed;
    this.provided = options.provided;
    this.statusCode = options.statusCode;
    this.requestId = options.requestId;
    this.errorData = options.errorData;
    this.retryAfterSeconds = options.retryAfterSeconds;
    this.detail = options.detail;
    this.detailLine = options.detailLine;
    this.detailRule = options.detailRule;
    this.networkCode = options.networkCode;
  }
}
