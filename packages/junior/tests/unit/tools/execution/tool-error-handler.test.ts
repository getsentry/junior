import { PluginToolInputError } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import { PluginCredentialFailureError } from "@/chat/credentials/plugin-credential-failure";
import { McpToolError } from "@/chat/mcp/errors";
import { OAuthProviderError } from "@/chat/oauth-response";
import { PluginToolDeniedError } from "@/chat/tool-support/plugin-tool-denied-error";
import {
  isExpectedToolFailure,
  toolErrorSpanAttributes,
} from "@/chat/tool-runtime/tool-error-handler";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";

function pluginInputErrorFromAnotherCopy(): Error {
  const error = new Error("The query is empty.");
  error.name = "PluginToolInputError";
  return error;
}

describe("isExpectedToolFailure", () => {
  it.each([
    ["a ToolInputError", new ToolInputError("Could not find edits[0]")],
    ["a PluginToolInputError", new PluginToolInputError("The query is empty.")],
    [
      "a PluginToolInputError from another package copy",
      pluginInputErrorFromAnotherCopy(),
    ],
    ["an MCP tool error", new McpToolError("The issue does not exist.")],
    ["a plugin denial", new PluginToolDeniedError("blocked by plugin")],
  ])("expects %s", (_kind, error) => {
    expect(isExpectedToolFailure(error)).toBe(true);
  });

  it("does not expect an error from a system call", () => {
    expect(isExpectedToolFailure(new Error("sandbox API failed"))).toBe(false);
  });
});

describe("toolErrorSpanAttributes", () => {
  it.each([
    [
      "a ToolInputError with a reason",
      new ToolInputError("Name exists", { reason: "workspace_name_exists" }),
      {
        "error.type": "tool_input_error",
        "app.tool_error.reason": "workspace_name_exists",
      },
    ],
    [
      "a PluginToolInputError with a reason",
      new PluginToolInputError("Rejected", { reason: "description_rejected" }),
      {
        "error.type": "tool_input_error",
        "app.tool_error.reason": "description_rejected",
      },
    ],
    [
      "a reason that is not a code",
      new ToolInputError("bad", { reason: "path /tmp/x exists" }),
      {
        "error.type": "tool_input_error",
        "app.tool_error.reason": "unspecified",
      },
    ],
    [
      "an MCP tool error",
      new McpToolError("mcp tool failed"),
      { "error.type": "tool_error", "app.tool_error.reason": "unspecified" },
    ],
    [
      "a plugin denial",
      new PluginToolDeniedError("blocked by plugin"),
      {
        "error.type": "plugin_tool_denied",
        "app.tool_error.reason": "unspecified",
      },
    ],
    [
      "an OAuth provider error",
      new OAuthProviderError({
        phase: "token_refresh",
        provider: "sentry",
        resourceHost: "sentry.io",
        status: 503,
      }),
      {
        "error.type": "oauth_provider_error",
        "app.tool_error.reason": "unspecified",
        "app.credential.provider": "sentry",
        "app.oauth.error.phase": "token_refresh",
        "http.response.status_code": 503,
        "server.address": "sentry.io",
      },
    ],
    [
      "a rejected plugin credential",
      new PluginCredentialFailureError("github", "GitHub rejected the token."),
      {
        "error.type": "PluginCredentialFailureError",
        "app.tool_error.reason": "unspecified",
        "app.credential.provider": "github",
      },
    ],
    [
      "a system error",
      new Error("sandbox API failed"),
      { "error.type": "Error", "app.tool_error.reason": "unspecified" },
    ],
  ])("classifies %s", (_kind, error, attributes) => {
    expect(toolErrorSpanAttributes(error)).toEqual(attributes);
  });
});
