import { describe, expect, it, vi } from "vitest";
import type { ManagedMcpTool } from "@/chat/mcp/tool-manager";
import { createCallMcpToolTool } from "@/chat/tools/skill/call-mcp-tool";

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
    const callMcpTool = createCallMcpToolTool(manager);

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
    const callMcpTool = createCallMcpToolTool(manager);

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
    const callMcpTool = createCallMcpToolTool(manager);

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
    const callMcpTool = createCallMcpToolTool(manager);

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
    const callMcpTool = createCallMcpToolTool(manager);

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
    const callMcpTool = createCallMcpToolTool(fakeManager([]));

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
    const callMcpTool = createCallMcpToolTool(fakeManager([]));

    expect(() =>
      callMcpTool.prepareArguments({
        tool_name: "mcp__demo__ping",
        query: "ignored",
        arguments: { query: "hello" },
      }),
    ).toThrow("callMcpTool MCP arguments must be nested under arguments");
  });

  it("rejects non-object nested MCP arguments", () => {
    const callMcpTool = createCallMcpToolTool(fakeManager([]));

    expect(() =>
      callMcpTool.prepareArguments({
        tool_name: "mcp__demo__ping",
        arguments: "hello",
      }),
    ).toThrow("callMcpTool arguments must be an object");
  });
});
