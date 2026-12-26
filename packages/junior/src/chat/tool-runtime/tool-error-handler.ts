import {
  getOAuthProviderErrorAttributes,
  OAuthProviderError,
} from "@/chat/oauth-response";
import {
  getMcpProviderErrorAttributes,
  McpProviderError,
  McpToolError,
} from "@/chat/mcp/errors";
import { PluginCredentialFailureError } from "@/chat/credentials/plugin-credential-failure";
import { SlackActionError } from "@/chat/slack-format/action-error";
import { PluginToolDeniedError } from "@/chat/tool-support/plugin-tool-denied-error";
import {
  isToolInputError,
  toolErrorReason,
} from "@/chat/tool-support/tool-input-error";
import {
  suggestionCount,
  ToolNameMissError,
} from "@/chat/tool-support/tool-name-suggestions";

export function toolErrorSpanAttributes(error: unknown) {
  return {
    "error.type": getToolErrorType(error),
    "app.tool_error.reason": toolErrorReason(error),
    ...getMcpProviderErrorAttributes(error),
    ...getOAuthProviderErrorAttributes(error),
    ...(error instanceof PluginCredentialFailureError
      ? { "app.credential.provider": error.provider }
      : undefined),
    ...(error instanceof ToolNameMissError
      ? { "app.tool_name_miss.suggestion_count": suggestionCount(error.hint) }
      : undefined),
  };
}

export function isExpectedToolFailure(error: unknown): boolean {
  return (
    error instanceof McpToolError ||
    error instanceof PluginToolDeniedError ||
    isToolInputError(error)
  );
}

function getToolErrorType(error: unknown): string {
  if (error instanceof McpToolError) return "tool_error";
  if (error instanceof McpProviderError) return "mcp_provider_error";
  if (error instanceof OAuthProviderError) return "oauth_provider_error";
  if (isToolInputError(error)) return "tool_input_error";
  if (error instanceof PluginToolDeniedError) return "plugin_tool_denied";
  return error instanceof Error ? error.name : "tool_execution_error";
}

export function getToolErrorAttributes(
  error: unknown,
): Record<string, string | number> {
  if (!(error instanceof SlackActionError)) {
    return {};
  }

  return {
    "app.slack.error_code": error.code,
    ...(error.apiError ? { "app.slack.api_error": error.apiError } : undefined),
    ...(error.detail ? { "app.slack.detail": error.detail } : undefined),
    ...(error.detailLine !== undefined
      ? { "app.slack.detail_line": error.detailLine }
      : undefined),
    ...(error.detailRule
      ? { "app.slack.detail_rule": error.detailRule }
      : undefined),
  };
}
