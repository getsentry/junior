import type { ThreadPrivacy } from "@/records/thread-values";

export type McpProviderErrorPhase =
  | "connect"
  | "list_tools"
  | "call_tool"
  | "close"
  | "oauth_callback";

export interface McpProviderErrorDetails {
  phase: McpProviderErrorPhase;
  provider: string;
  missingSession?: boolean | undefined;
  resourceHost?: string | undefined;
  status?: number | undefined;
}

export class McpProviderError extends Error {
  readonly phase: McpProviderErrorPhase;
  readonly provider: string;
  readonly missingSession?: boolean | undefined;
  readonly resourceHost?: string | undefined;
  readonly status?: number | undefined;

  constructor(details: McpProviderErrorDetails) {
    super(`MCP provider ${details.phase.replace("_", " ")} failed`);
    this.name = "McpProviderError";
    this.phase = details.phase;
    this.provider = details.provider;
    this.missingSession = details.missingSession;
    this.resourceHost = details.resourceHost;
    this.status = details.status;
  }
}

function providerStatus(error: unknown): number | undefined {
  if (!error || typeof error !== "object") {
    return undefined;
  }
  const value = error as { code?: unknown; status?: unknown };
  const status =
    typeof value.status === "number"
      ? value.status
      : typeof value.code === "number"
        ? value.code
        : undefined;
  return status !== undefined && status >= 100 && status <= 599
    ? status
    : undefined;
}

export function toMcpProviderError(
  error: unknown,
  details: McpProviderErrorDetails,
): McpProviderError {
  if (error instanceof McpProviderError) {
    return error;
  }
  return new McpProviderError({
    ...details,
    status: details.status ?? providerStatus(error),
  });
}

export function getMcpProviderErrorAttributes(
  error: unknown,
): Record<string, string | number> {
  if (!(error instanceof McpProviderError)) {
    return {};
  }
  return {
    "app.credential.provider": error.provider,
    "app.mcp.error.phase": error.phase,
    ...(error.status !== undefined
      ? { "http.response.status_code": error.status }
      : undefined),
    ...(error.resourceHost
      ? { "server.address": error.resourceHost }
      : undefined),
  };
}

export class McpToolError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "McpToolError";
  }
}

export class McpToolResultError extends McpToolError {
  constructor(message: string) {
    super(message);
    this.name = "McpToolResultError";
  }
}

export class McpServiceAccountRequiredError extends McpToolError {
  readonly provider: string;

  constructor(provider: string, displayName: string) {
    super(
      `${displayName} is not available yet. This app uses a shared ${displayName} account for everyone, and an admin must connect it on the dashboard Admin page.`,
    );
    this.name = "McpServiceAccountRequiredError";
    this.provider = provider;
  }
}

export class McpServiceAccountToolError extends McpToolError {
  constructor(displayName: string, toolName: string) {
    super(
      `${displayName} tool ${toolName} is not available: the shared ${displayName} account cannot use it`,
    );
    this.name = "McpServiceAccountToolError";
  }
}

export function getMcpAwareErrorType(error: unknown, fallback: string): string {
  if (error instanceof McpToolError) {
    return "tool_error";
  }
  if (error instanceof McpProviderError) {
    return "mcp_provider_error";
  }
  return error instanceof Error ? error.name : fallback;
}

export function getMcpAwareErrorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

export function getMcpAwareTelemetryMessage(
  error: unknown,
  _privacy: ThreadPrivacy | undefined,
): string {
  if (error instanceof McpToolError) {
    return "MCP tool call failed";
  }
  if (error instanceof McpProviderError) {
    return error.message;
  }
  return getMcpAwareErrorMessage(error);
}
