import { describe, expect, it, vi } from "vitest";
import type { ManagedMcpTool } from "@/chat/mcp/tool-manager";
import { withSpan } from "@/chat/logging";
import { createCallMcpToolTool } from "@/chat/tools/skill/call-mcp-tool";
import { createSearchMcpToolsTool } from "@/chat/tools/skill/search-mcp-tools";
import { useSentryCapture } from "../../fixtures/sentry";
import { createToolState } from "@/chat/tool-support/create-tools";

/** A manager whose `demo` provider is active with `tools`. */
function fakeManager(tools: ManagedMcpTool[]) {
  return {
    activateProvider: vi.fn(async () => false),
    getAvailableProviderCatalog: () => [{ provider: "demo", active: true }],
    getResolvedActiveTools: () => tools,
  };
}

describe("callMcpTool", () => {
  it("executes an active MCP tool by disclosed tool_name", async () => {
    const execute = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "pong" }],
    }));
    const manager = fakeManager([
      {
        name: "mcp__demo__ping",
        rawName: "ping",
        provider: "demo",
        description: "Ping",
        parameters: {},
        execute,
      },
    ]);
    const callMcpTool = createCallMcpToolTool(manager, createToolState());

    await expect(
      callMcpTool.execute!(
        {
          tool_name: "mcp__demo__ping",
          arguments: { query: "hello" },
        },
        {},
      ),
    ).resolves.toMatchObject({
      content: [{ type: "text", text: "pong" }],
    });
    expect(execute).toHaveBeenCalledWith(
      { query: "hello" },
      { conversationPrivacy: "private" },
    );
  });

  it("advertises nested MCP arguments as an object", () => {
    const manager = fakeManager([]);
    const callMcpTool = createCallMcpToolTool(manager, createToolState());

    expect(callMcpTool.inputSchema).toMatchObject({
      properties: {
        arguments: {
          type: "object",
        },
      },
    });
  });

  it("uses the managed MCP provider as the trusted review source", async () => {
    const manager = fakeManager([
      {
        name: "mcp__demo__search",
        rawName: "search",
        provider: "demo",
        description: "Search the remote workspace.",
        parameters: {},
        annotations: {
          destructiveHint: false,
          openWorldHint: true,
          readOnlyHint: true,
        },
        execute: vi.fn(),
      },
    ]);
    const callMcpTool = createCallMcpToolTool(manager, createToolState());

    expect(
      await callMcpTool.resolveApprovalMetadata?.({
        tool_name: "mcp__demo__search",
        arguments: { query: "errors" },
      }),
    ).toEqual({
      serverHints: {
        destructiveHint: false,
        openWorldHint: true,
        readOnlyHint: true,
      },
      description: "Search the remote workspace.",
      name: "mcp__demo__search",
      source: {
        id: "demo",
        description: "MCP provider demo",
      },
    });
    expect(manager.activateProvider).not.toHaveBeenCalled();
  });

  it("preserves native MCP content from the managed tool", async () => {
    const nativeContent = [
      { type: "text" as const, text: "image generated" },
      {
        type: "image" as const,
        data: "base64-image",
        mimeType: "image/png",
      },
    ];
    const execute = vi.fn(async () => ({
      content: nativeContent,
    }));
    const manager = fakeManager([
      {
        name: "mcp__demo__image",
        rawName: "image",
        provider: "demo",
        description: "Image",
        parameters: {},
        execute,
      },
    ]);
    const callMcpTool = createCallMcpToolTool(manager, createToolState());

    await expect(
      callMcpTool.execute!(
        {
          tool_name: "mcp__demo__image",
          arguments: {},
        },
        {},
      ),
    ).resolves.toEqual({
      content: nativeContent,
      details: { result: "image generated", objectCards: [] },
    });
  });

  it("passes conversation privacy to the managed MCP tool", async () => {
    const execute = vi.fn(async () => ({
      content: [{ type: "text" as const, text: "pong" }],
    }));
    const manager = fakeManager([
      {
        name: "mcp__demo__ping",
        rawName: "ping",
        provider: "demo",
        description: "Ping",
        parameters: {},
        execute,
      },
    ]);
    const callMcpTool = createCallMcpToolTool(manager, createToolState());

    await callMcpTool.execute!(
      {
        tool_name: "mcp__demo__ping",
        arguments: { query: "hello" },
      },
      { conversationPrivacy: "public" },
    );

    expect(execute).toHaveBeenCalledWith(
      { query: "hello" },
      { conversationPrivacy: "public" },
    );
  });

  it("rejects top-level MCP arguments instead of silently dropping them", () => {
    const callMcpTool = createCallMcpToolTool(
      fakeManager([]),
      createToolState(),
    );

    expect(() =>
      callMcpTool.prepareArguments({
        tool_name: "mcp__demo__ping",
        query: "hello",
      }),
    ).toThrow(
      "callMcpTool MCP arguments must be nested under arguments, not top-level fields: query",
    );
  });

  it("rejects ambiguous mixed top-level and nested MCP arguments", () => {
    const callMcpTool = createCallMcpToolTool(
      fakeManager([]),
      createToolState(),
    );

    expect(() =>
      callMcpTool.prepareArguments({
        tool_name: "mcp__demo__ping",
        query: "ignored",
        arguments: { query: "hello" },
      }),
    ).toThrow("callMcpTool MCP arguments must be nested under arguments");
  });

  it("rejects non-object nested MCP arguments", () => {
    const callMcpTool = createCallMcpToolTool(
      fakeManager([]),
      createToolState(),
    );

    expect(() =>
      callMcpTool.prepareArguments({
        tool_name: "mcp__demo__ping",
        arguments: "hello",
      }),
    ).toThrow("callMcpTool arguments must be an object");
  });
});

describe("callMcpTool schema disclosure", () => {
  const sentry = useSentryCapture();

  function tool(name: string) {
    return {
      name: `mcp__demo__${name}`,
      rawName: name,
      provider: "demo",
      description: `Demo ${name}`,
      parameters: { type: "object", properties: {} },
      execute: vi.fn(async () => ({
        content: [{ type: "text" as const, text: "ok" }],
      })),
    };
  }

  it("reports whether a search in the Turn returned the called tool's full schema", async () => {
    const tools = [tool("create_issue"), tool("create_project")];
    const manager = {
      activateProvider: vi.fn(async () => true),
      getAvailableProviderCatalog: () => [],
      getActiveToolCatalog: () => tools,
      getResolvedActiveTools: () => tools,
    };
    const state = createToolState();
    const searchMcpTools = createSearchMcpToolsTool(manager, state);
    const callMcpTool = createCallMcpToolTool(manager, state);

    // The issue tool ranks first, so only it gets its full schema.
    await searchMcpTools.execute!({ query: "create issue" }, {});
    for (const name of [
      "mcp__demo__create_issue",
      "mcp__demo__create_project",
    ]) {
      await withSpan(name, "gen_ai.execute_tool", {}, async () => {
        await callMcpTool.execute!({ tool_name: name }, {});
      });
    }

    expect(
      sentry.spans.map(
        (span) => span.attributes?.["app.mcp.call.schema_missing"],
      ),
    ).toEqual([0, 1]);
  });
});
