import { describe, expect, it, vi } from "vitest";
import { createSearchMcpToolsTool } from "@/chat/tools/skill/search-mcp-tools";
import { createToolState } from "@/chat/tool-support/create-tools";

describe("searchMcpTools", () => {
  function buildManager() {
    return {
      activateProvider: vi.fn(async () => true),
      getAvailableProviderCatalog: vi.fn(() => [
        {
          provider: "demo",
          description: "Demo provider",
          active: true,
        },
        {
          provider: "linear",
          description: "Linear issues",
          active: false,
        },
      ]),
      getActiveToolCatalog: vi.fn((_options?: { provider?: string }) => [
        {
          name: "mcp__demo__create_issue",
          rawName: "create_issue",
          provider: "demo",
          description: "Create an issue",
          parameters: {
            type: "object",
            properties: {
              title: { type: "string", description: "Issue title" },
              labels: {
                type: "array",
                items: { type: "string" },
                description: "Issue labels",
              },
              metadata: {
                type: "object",
                description: "Issue metadata",
              },
            },
            required: ["title"],
          },
          outputSchema: {
            type: "object",
            properties: { id: { type: "string" } },
            required: ["id"],
          },
          annotations: { destructiveHint: true },
        },
        {
          name: "mcp__demo__list_projects",
          rawName: "list_projects",
          provider: "demo",
          description: "List projects",
          parameters: { type: "object", properties: {} },
        },
      ]),
    };
  }

  it("returns the full input schema for the top match and previews for the rest", async () => {
    const manager = buildManager();
    const searchMcpTools = createSearchMcpToolsTool(manager, createToolState());

    const result = (await searchMcpTools.execute!(
      { query: "issue title projects" },
      {},
    )) as {
      total_active_tools: number;
      returned_tools: number;
      execution_tool: string;
      available_providers: unknown[];
      tools: unknown[];
    };

    expect(result).toMatchObject({ execution_tool: "callMcpTool" });
    expect(result).not.toHaveProperty("data");
    const privateTraceResult = searchMcpTools.privateTraceResult?.(result);
    expect(privateTraceResult).toEqual({
      total_active_tools: result.total_active_tools,
      returned_tools: result.returned_tools,
      execution_tool: result.execution_tool,
      available_providers: result.available_providers,
      tools: result.tools,
    });
    // The provider output schema and annotations stay out of the result.
    expect(result.tools).toEqual([
      {
        tool_name: "mcp__demo__create_issue",
        mcp_tool_name: "create_issue",
        provider: "demo",
        description: "Create an issue",
        input_schema: {
          type: "object",
          properties: {
            title: { type: "string", description: "Issue title" },
            labels: {
              type: "array",
              items: { type: "string" },
              description: "Issue labels",
            },
            metadata: {
              type: "object",
              description: "Issue metadata",
            },
          },
          required: ["title"],
        },
      },
      {
        tool_name: "mcp__demo__list_projects",
        mcp_tool_name: "list_projects",
        provider: "demo",
        description: "List projects",
        params: "No arguments.",
      },
    ]);
  });

  it("matches parameter names and descriptions, not schema keywords", async () => {
    const searchMcpTools = createSearchMcpToolsTool(
      buildManager(),
      createToolState(),
    );

    const byParameter = (await searchMcpTools.execute!(
      { query: "labels" },
      {},
    )) as { tools: Array<{ tool_name: string }> };
    const byKeyword = (await searchMcpTools.execute!(
      { query: "required" },
      {},
    )) as { tools: Array<{ tool_name: string }> };

    expect(byParameter.tools.map((tool) => tool.tool_name)).toEqual([
      "mcp__demo__create_issue",
    ]);
    expect(byKeyword.tools).toEqual([]);
  });

  it("lists active provider tools without a query as previews", async () => {
    const manager = buildManager();
    const searchMcpTools = createSearchMcpToolsTool(manager, createToolState());
    // The description reads the catalog once; the search itself must not.
    manager.getAvailableProviderCatalog.mockClear();

    const result = (await searchMcpTools.execute!(
      { provider: "demo", intent: "list demo tools", max_results: 10 },
      {},
    )) as {
      query: string | null;
      provider: string | null;
      tools: Array<{ tool_name: string }>;
    };

    expect(result).toMatchObject({
      query: null,
      provider: "demo",
      tools: [
        {
          tool_name: "mcp__demo__create_issue",
          params: "title: string, labels?: string[], metadata?: object",
        },
        {
          tool_name: "mcp__demo__list_projects",
          params: "No arguments.",
        },
      ],
    });
    expect(result.tools[0]).not.toHaveProperty("input_schema");
    expect(manager.getActiveToolCatalog).toHaveBeenCalledWith({
      provider: "demo",
    });
    expect(manager.getAvailableProviderCatalog).not.toHaveBeenCalled();
  });

  it("returns configured provider matches without connecting when provider is omitted", async () => {
    const manager = buildManager();
    const searchMcpTools = createSearchMcpToolsTool(manager, createToolState());

    const result = (await searchMcpTools.execute!(
      { query: "linear", max_results: 10 },
      {},
    )) as {
      available_providers: Array<{
        provider: string;
        description: string;
        active: boolean;
      }>;
      tools: Array<{ tool_name: string }>;
    };

    expect(result.available_providers).toEqual([
      {
        provider: "linear",
        description: "Linear issues",
        active: false,
      },
    ]);
    expect(result.tools).toEqual([]);
    expect(manager.activateProvider).not.toHaveBeenCalled();
  });

  it("offers the configured providers when the provider name is not one of them", async () => {
    const manager = buildManager();
    manager.activateProvider.mockResolvedValue(false);
    manager.getActiveToolCatalog.mockReturnValue([]);
    const searchMcpTools = createSearchMcpToolsTool(manager, createToolState());

    // A display name finds the provider whose name or description has it.
    await expect(
      searchMcpTools.execute!({ provider: "Linear issues" }, {}),
    ).resolves.toMatchObject({
      available_providers: [
        { provider: "linear", description: "Linear issues", active: false },
      ],
      tools: [],
    });
    // A name that matches nothing gets every configured provider.
    await expect(
      searchMcpTools.execute!({ provider: "tracker" }, {}),
    ).resolves.toMatchObject({
      available_providers: [
        expect.objectContaining({ provider: "demo" }),
        expect.objectContaining({ provider: "linear" }),
      ],
    });
    // A configured provider with no tools gets no suggestions.
    await expect(
      searchMcpTools.execute!({ provider: "linear" }, {}),
    ).resolves.toMatchObject({ available_providers: [] });
  });

  it("requires an intent with a provider", () => {
    const searchMcpTools = createSearchMcpToolsTool(
      buildManager(),
      createToolState(),
    );

    expect(() =>
      searchMcpTools.prepareArguments({ provider: "demo", query: "issue" }),
    ).toThrow("Pass intent with provider.");
    expect(
      searchMcpTools.prepareArguments({
        provider: "demo",
        intent: "file the bug in Demo",
      }),
    ).toEqual({ provider: "demo", intent: "file the bug in Demo" });
    expect(searchMcpTools.prepareArguments({ query: "issue" })).toEqual({
      query: "issue",
    });
  });

  it("names every configured provider in its description", () => {
    const searchMcpTools = createSearchMcpToolsTool(
      buildManager(),
      createToolState(),
    );

    expect(searchMcpTools.description).toContain(
      "Configured providers:\n- demo: Demo provider\n- linear: Linear issues",
    );
  });
});
