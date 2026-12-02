import { describe, expect, it } from "vitest";
import { withSpan } from "@/chat/logging";
import { McpToolError } from "@/chat/mcp/errors";
import { OAuthProviderError } from "@/chat/oauth-response";
import { PluginCredentialFailureError } from "@/chat/services/plugin-auth-orchestration";
import { handleToolExecutionError } from "@/chat/tool-support/tool-error-handler";
import { useLogRecords } from "../../fixtures/logging";
import { useSentryCapture } from "../../fixtures/sentry";

const records = useLogRecords();
const sentry = useSentryCapture();

/** Run the handler inside a tool span and return that span's attributes. */
async function handleInSpan(
  ...args: Parameters<typeof handleToolExecutionError>
): Promise<Record<string, unknown> | undefined> {
  await withSpan("execute_tool", "gen_ai.execute_tool", {}, async () => {
    expect(() => handleToolExecutionError(...args)).toThrow(args[0] as Error);
  });
  return sentry.spans.find(
    (span) => span.attributes?.["sentry.op"] === "gen_ai.execute_tool",
  )?.attributes;
}

function logged(level: string) {
  return records.filter((record) => record.level === level);
}

describe("handleToolExecutionError", () => {
  it("uses the MCP semantic error type for MCP tool results", async () => {
    const error = new McpToolError("remote tool failed");

    const span = await handleInSpan(
      error,
      "callMcpTool",
      "tool-call-id",
      true,
      "private",
    );

    expect(span?.["error.type"]).toBe("tool_error");
    expect(logged("warn")).toEqual([
      expect.objectContaining({
        eventName: "agent.tool_call.failed",
        attributes: expect.objectContaining({
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": "callMcpTool",
          "gen_ai.tool.call.id": "tool-call-id",
          "error.type": "tool_error",
          "exception.message": "MCP tool call failed",
        }),
      }),
    ]);
    expect(JSON.stringify(records)).not.toContain("remote tool failed");
    expect(sentry.events).toEqual([]);
  });

  it("reports only safe OAuth provider diagnostics", async () => {
    const error = new OAuthProviderError({
      phase: "token_refresh",
      provider: "sentry",
      resourceHost: "sentry.io",
      status: 503,
    });

    await handleInSpan(error, "bash", "tool-call-id", true);

    const safeAttributes = {
      "app.credential.provider": "sentry",
      "app.oauth.error.phase": "token_refresh",
      "http.response.status_code": 503,
      "server.address": "sentry.io",
    };
    expect(logged("warn")).toEqual([
      expect.objectContaining({
        eventName: "agent.tool_call.failed",
        attributes: expect.objectContaining({
          ...safeAttributes,
          "error.type": "oauth_provider_error",
          "exception.message": "OAuth provider token refresh failed",
        }),
      }),
    ]);
    expect(sentry.events).toHaveLength(1);
    expect(sentry.events[0]?.extra).toEqual(
      expect.objectContaining(safeAttributes),
    );
  });

  it("logs plugin credential failures as credential events", async () => {
    const error = new PluginCredentialFailureError(
      "github",
      "GitHub credentials were rejected while running `gh repo view secret`.",
    );

    const span = await handleInSpan(error, "bash", "tool-call-id", true);

    expect(span).toEqual(
      expect.objectContaining({
        "app.credential.provider": "github",
        "error.type": "PluginCredentialFailureError",
      }),
    );
    expect(records).toEqual([
      expect.objectContaining({
        eventName: "plugin.credential.rejected",
        level: "info",
        attributes: expect.objectContaining({
          "app.credential.provider": "github",
          "gen_ai.operation.name": "execute_tool",
          "gen_ai.tool.name": "bash",
          "gen_ai.tool.call.id": "tool-call-id",
          "error.type": "PluginCredentialFailureError",
        }),
      }),
    ]);
    expect(sentry.events).toEqual([]);
    expect(JSON.stringify(records)).not.toContain("gh repo view secret");
  });
});
