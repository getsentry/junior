import {
  logException,
  logInfo,
  logWarn,
  setSpanAttributes,
  type SetSpanAttributes,
} from "@/chat/logging";
import type { ConversationPrivacy } from "@/chat/conversation-privacy";
import {
  getOAuthProviderErrorAttributes,
  OAuthProviderError,
} from "@/chat/oauth-response";
import {
  getMcpAwareTelemetryMessage,
  getMcpProviderErrorAttributes,
  McpProviderError,
  McpToolError,
} from "@/chat/mcp/errors";
import { PluginCredentialFailureError } from "@/chat/services/plugin-auth-orchestration";
import { SlackActionError } from "@/chat/slack/client";
import { PluginToolDeniedError } from "@/chat/tool-support/plugin-tool-denied-error";
import { isToolInputError } from "@/chat/tool-support/tool-input-error";
import {
  suggestionCount,
  ToolNameMissError,
} from "@/chat/tool-support/tool-name-suggestions";
import {
  ToolActionRejectedError,
  ToolActionReviewLimitError,
  ToolActionReviewUnavailableError,
} from "@/chat/guardian/gate";

/** The span attributes of a tool call that threw `error`. */
export function toolErrorSpanAttributes(error: unknown) {
  return {
    "error.type": getToolErrorType(error),
    "app.tool_error.reason": getToolErrorReason(error),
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

/**
 * Whether a tool error is expected, so it is not a Sentry exception: an MCP
 * error, a model input error, or a plugin policy denial.
 */
export function isExpectedToolFailure(error: unknown): boolean {
  return (
    error instanceof McpToolError ||
    error instanceof PluginToolDeniedError ||
    isToolInputError(error)
  );
}

const TOOL_ERROR_REASON = /^[a-z][a-z0-9_]{0,63}$/;

// Read `reason` by shape, so an error from another copy of the plugin API
// package keeps it. A value that is not a code is dropped, so no text leaks.
function getToolErrorReason(error: unknown): string {
  const reason =
    isToolInputError(error) && error instanceof Error && "reason" in error
      ? error.reason
      : undefined;
  return typeof reason === "string" && TOOL_ERROR_REASON.test(reason)
    ? reason
    : "unspecified";
}

/** Classify tool errors into stable observability types. */
function getToolErrorType(error: unknown): string {
  if (error instanceof McpToolError) return "tool_error";
  if (error instanceof McpProviderError) return "mcp_provider_error";
  if (error instanceof OAuthProviderError) return "oauth_provider_error";
  if (isToolInputError(error)) return "tool_input_error";
  if (error instanceof PluginToolDeniedError) return "plugin_tool_denied";
  return error instanceof Error ? error.name : "tool_execution_error";
}

/** The extra attributes that main reports for a Slack tool error. */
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

/** Handle tool execution errors: set span attributes, log, and rethrow. */
export function handleToolExecutionError(
  error: unknown,
  toolName: string,
  toolCallId: string | undefined,
  shouldTrace: boolean,
  conversationPrivacy?: ConversationPrivacy,
  setExecutionSpanAttributes?: SetSpanAttributes,
): never {
  if (
    error instanceof ToolActionRejectedError ||
    error instanceof ToolActionReviewLimitError ||
    error instanceof ToolActionReviewUnavailableError
  ) {
    throw error;
  }
  const errorAttributes = toolErrorSpanAttributes(error);
  const errorType = errorAttributes["error.type"];
  const errorMessage = getMcpAwareTelemetryMessage(error, conversationPrivacy);
  if (setExecutionSpanAttributes) {
    setExecutionSpanAttributes(errorAttributes);
  } else {
    setSpanAttributes(errorAttributes);
  }

  if (error instanceof PluginCredentialFailureError) {
    if (shouldTrace) {
      logInfo("plugin.credential.rejected", {
        "app.credential.provider": error.provider,
        "gen_ai.operation.name": "execute_tool",
        "gen_ai.tool.name": toolName,
        ...(toolCallId ? { "gen_ai.tool.call.id": toolCallId } : undefined),
        "error.type": errorType,
      });
    }
    throw error;
  }

  if (shouldTrace) {
    logWarn("agent.tool_call.failed", {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": toolName,
      ...(toolCallId ? { "gen_ai.tool.call.id": toolCallId } : undefined),
      ...errorAttributes,
      "exception.message": errorMessage,
    });
  }

  if (!isExpectedToolFailure(error)) {
    logException(error, "agent.tool_call.failed", {
      "gen_ai.operation.name": "execute_tool",
      "gen_ai.tool.name": toolName,
      ...(toolCallId ? { "gen_ai.tool.call.id": toolCallId } : undefined),
      ...errorAttributes,
      ...getToolErrorAttributes(error),
    });
  }

  throw error;
}
