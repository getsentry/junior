import { PluginToolInputError } from "@sentry/junior-plugin-api";
import { describe, expect, it } from "vitest";
import {
  ToolActionRejectedError,
  ToolActionReviewUnavailableError,
} from "@/chat/guardian/gate";
import { withSpan } from "@/chat/logging";
import { McpToolError } from "@/chat/mcp/errors";
import { PluginToolDeniedError } from "@/chat/tool-support/plugin-tool-denied-error";
import {
  handleToolExecutionError,
  isExpectedToolFailure,
} from "@/chat/tool-support/tool-error-handler";
import { ToolInputError } from "@/chat/tool-support/tool-input-error";
import { useLogRecords } from "../../../fixtures/logging";
import { useSentryCapture } from "../../../fixtures/sentry";

const records = useLogRecords();
const sentry = useSentryCapture();

/** Run the handler inside a tool span and return that span's attributes. */
async function toolSpanAttributes(
  error: Error,
  toolName: string,
): Promise<Record<string, unknown> | undefined> {
  await withSpan("execute_tool", "gen_ai.execute_tool", {}, async () => {
    expect(() =>
      handleToolExecutionError(error, toolName, "call_1", true),
    ).toThrow(error);
  });
  return sentry.spans.find(
    (span) => span.attributes?.["sentry.op"] === "gen_ai.execute_tool",
  )?.attributes;
}

/** Run the handler inside a tool span and return that span's error type. */
async function errorTypeInSpan(
  error: Error,
  toolName: string,
): Promise<unknown> {
  return (await toolSpanAttributes(error, toolName))?.["error.type"];
}

function warnings() {
  return records.filter((record) => record.level === "warn");
}

describe("handleToolExecutionError", () => {
  it("reports system errors to Sentry", async () => {
    const error = new Error("sandbox API failed");

    expect(await errorTypeInSpan(error, "editFile")).toBe("Error");
    expect(sentry.events).toHaveLength(1);
  });

  it("does not report ToolInputError to Sentry", async () => {
    const error = new ToolInputError("Could not find edits[0] in file.ts");

    expect(await errorTypeInSpan(error, "editFile")).toBe("tool_input_error");
    expect(sentry.events).toEqual([]);
    expect(warnings()).toHaveLength(1);
  });

  it("does not report plugin policy denials to Sentry", async () => {
    const error = new PluginToolDeniedError("blocked by plugin");

    expect(await errorTypeInSpan(error, "bash")).toBe("plugin_tool_denied");
    expect(sentry.events).toEqual([]);
    expect(warnings()).toHaveLength(1);
  });

  it("does not report McpToolError to Sentry", async () => {
    const error = new McpToolError("mcp tool failed");

    expect(await errorTypeInSpan(error, "mcpTool")).toBe("tool_error");
    expect(sentry.events).toEqual([]);
  });

  it.each([
    [
      "a ToolInputError reason",
      new ToolInputError("Workspace name already exists: relay", {
        reason: "workspace_name_exists",
      }),
      "workspace_name_exists",
    ],
    [
      "a PluginToolInputError reason",
      new PluginToolInputError("Pull request description rejected.", {
        reason: "pull_request_description_rejected",
      }),
      "pull_request_description_rejected",
    ],
    [
      "the fallback for an input error with no reason",
      new ToolInputError("Could not find edits[0] in file.ts"),
      "unspecified",
    ],
    [
      "the fallback for a reason that is not a code",
      new ToolInputError("bad", { reason: "path /tmp/x exists" }),
      "unspecified",
    ],
    [
      "the fallback for a system error",
      new Error("sandbox API failed"),
      "unspecified",
    ],
  ])("records %s on the tool span", async (_kind, error, reason) => {
    expect(
      (await toolSpanAttributes(error, "createPullRequest"))?.[
        "app.tool_error.reason"
      ],
    ).toBe(reason);
  });

  it("leaves Guardian errors to their owning boundary", async () => {
    for (const error of [
      new ToolActionRejectedError(
        "deny",
        "The action does not match the request.",
      ),
      new ToolActionReviewUnavailableError(),
    ]) {
      expect(await errorTypeInSpan(error, "deleteRecord")).toBeUndefined();
    }
    expect(sentry.events).toEqual([]);
    expect(records).toEqual([]);
  });
});

/** A `PluginToolInputError` from another copy of the plugin API package. */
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
