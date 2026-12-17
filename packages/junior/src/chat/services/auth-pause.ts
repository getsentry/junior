export type AuthorizationPauseKind = "mcp" | "plugin";

export const AUTH_WAIT_REASON_PREFIX = "auth:";
export type AuthorizationPauseDisposition = "link_already_sent" | "link_sent";

export class AuthorizationPauseError extends Error {
  readonly disposition: AuthorizationPauseDisposition;
  readonly kind: AuthorizationPauseKind;
  readonly provider: string;
  readonly providerDisplayName: string;
  readonly requestText?: string | undefined;

  constructor(
    kind: AuthorizationPauseKind,
    provider: string,
    providerDisplayName: string,
    disposition: AuthorizationPauseDisposition,
    requestText?: string,
  ) {
    super(
      kind === "mcp"
        ? `MCP authorization started for ${provider}`
        : `Plugin authorization started for ${provider}`,
    );
    this.name =
      kind === "mcp"
        ? "McpAuthorizationPauseError"
        : "PluginAuthorizationPauseError";
    this.disposition = disposition;
    this.kind = kind;
    this.provider = provider;
    this.providerDisplayName = providerDisplayName;
    this.requestText = requestText;
  }
}

export class AuthorizationFlowDisabledError extends Error {
  readonly kind: AuthorizationPauseKind;
  readonly provider: string;

  constructor(kind: AuthorizationPauseKind, provider: string) {
    super(
      `Authorization is required for ${provider}, but this turn cannot start an authorization flow.`,
    );
    this.name = "AuthorizationFlowDisabledError";
    this.kind = kind;
    this.provider = provider;
  }
}
