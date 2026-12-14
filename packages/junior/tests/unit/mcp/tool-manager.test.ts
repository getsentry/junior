import type { CallToolResult } from "@modelcontextprotocol/sdk/types.js";
import { describe, expect, it, vi } from "vitest";
import * as z from "zod";
import { McpAuthorizationRequiredError } from "@/chat/mcp/client";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import type { PluginDefinition } from "@/chat/plugins/types";
import type { McpFakeTool } from "../../msw/handlers/mcp-handshake";
import { useAppContext } from "../../fixtures/app-context";
import { useLogRecords } from "../../fixtures/logging";
import {
  oauthClientWithoutTokens,
  serveMcpServer,
} from "../../fixtures/mcp-http-server";

const MCP_URL = "https://mcp.example.com/mcp";

function buildPlugin(
  name = "demo",
  options: {
    allowedTools?: string[];
    skipReview?: string[];
    wrappedTools?: string[];
  } = {},
): PluginDefinition {
  return {
    dir: `/tmp/plugins/${name}`,
    skillsDir: `/tmp/plugins/${name}/skills`,
    manifest: {
      name,
      displayName: "Demo",
      description: "Demo MCP plugin",
      configKeys: [],
      mcp: {
        transport: "http",
        url: MCP_URL,
        ...(options.allowedTools
          ? { allowedTools: options.allowedTools }
          : undefined),
        ...(options.wrappedTools
          ? { wrappedTools: options.wrappedTools }
          : undefined),
        ...(options.skipReview
          ? { guardian: { skipReview: options.skipReview } }
          : undefined),
      },
    },
  };
}

function pingTool(call?: McpFakeTool["call"]): McpFakeTool {
  return {
    name: "ping",
    title: "Ping",
    description: "Ping the remote MCP server",
    inputSchema: { query: z.string().optional() },
    annotations: {
      destructiveHint: false,
      openWorldHint: true,
      readOnlyHint: true,
    },
    ...(call ? { call } : undefined),
  };
}

function initializeCount(methods: readonly string[]): number {
  return methods.filter((method) => method === "initialize").length;
}

const testApp = useAppContext();

describe("McpToolManager", () => {
  it("activates plugin-scoped MCP tools once with collision-safe names", async () => {
    const ping = vi.fn<NonNullable<McpFakeTool["call"]>>(() => ({
      content: [{ type: "text", text: "pong" }],
    }));
    const server = serveMcpServer(MCP_URL, [pingTool(ping)]);
    const manager = new McpToolManager(testApp(), [buildPlugin()]);

    expect(await manager.activateProvider("demo")).toBe(true);
    expect(await manager.activateProvider("demo")).toBe(false);
    expect(manager.getActiveProviders()).toEqual(["demo"]);

    const tools = manager.getActiveToolCatalog();
    expect(tools).toHaveLength(1);
    expect(tools[0]?.name).toBe("mcp__demo__ping");
    expect(tools[0]?.rawName).toBe("ping");
    expect(tools[0]?.description).toBe("[demo] Ping the remote MCP server");
    expect(tools[0]?.annotations).toEqual({
      destructiveHint: false,
      openWorldHint: true,
      readOnlyHint: true,
    });

    const resolvedTools = manager.getResolvedActiveTools();
    expect(resolvedTools).toHaveLength(1);
    const result = await resolvedTools[0]!.execute({ query: "hello" });

    expect(ping).toHaveBeenCalledWith({ query: "hello" });
    expect(result.content).toEqual([{ type: "text", text: "pong" }]);
    expect(initializeCount(server.methods)).toBe(1);

    await manager.close();
    expect(manager.getActiveToolCatalog()).toEqual([]);
  });

  it("creates one provider client across concurrent activations", async () => {
    const server = serveMcpServer(MCP_URL, [pingTool()]);
    let finishProvider: (() => void) | undefined;
    const authProviderFactory = vi.fn(
      async () =>
        await new Promise<undefined>((resolve) => {
          finishProvider = () => resolve(undefined);
        }),
    );
    const manager = new McpToolManager(testApp(), [buildPlugin()], {
      authProviderFactory,
    });

    const first = manager.activateProvider("demo");
    const second = manager.activateProvider("demo");

    await vi.waitFor(() =>
      expect(authProviderFactory).toHaveBeenCalledTimes(1),
    );
    finishProvider?.();
    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(initializeCount(server.methods)).toBe(1);
  });

  it("throws expected MCP tool errors", async () => {
    serveMcpServer(MCP_URL, [
      { name: "ping", inputSchema: { filter: z.object({}) } },
    ]);
    const manager = new McpToolManager(testApp(), [buildPlugin()]);
    await manager.activateProvider("demo");

    const resolvedTools = manager.getResolvedActiveTools();
    await expect(resolvedTools[0]!.execute({})).rejects.toThrow(
      "expected object, received undefined",
    );
  });

  it("keeps native MCP image content without duplicating text content", async () => {
    const data = Buffer.from("png-bytes").toString("base64");
    serveMcpServer(MCP_URL, [
      pingTool(() => ({
        content: [
          { type: "text", text: "image generated" },
          { type: "image", data, mimeType: "image/png" },
        ],
      })),
    ]);
    const manager = new McpToolManager(testApp(), [buildPlugin()]);
    await manager.activateProvider("demo");

    const result = await manager.getResolvedActiveTools()[0]!.execute({});

    expect(result.content).toEqual([
      { type: "text", text: "image generated" },
      {
        type: "image",
        data,
        mimeType: "image/png",
      },
    ]);

    await manager.close();
  });

  it("uses MCP structuredContent as model-visible text when no image content is present", async () => {
    serveMcpServer(MCP_URL, [
      pingTool(() => ({
        content: [{ type: "text", text: "raw text" }],
        structuredContent: {
          count: 2,
          values: ["alpha", "beta"],
        },
      })),
    ]);
    const manager = new McpToolManager(testApp(), [buildPlugin()]);
    await manager.activateProvider("demo");

    const result = await manager.getResolvedActiveTools()[0]!.execute({});

    expect(result.content).toEqual([
      {
        type: "text",
        text: JSON.stringify(
          {
            count: 2,
            values: ["alpha", "beta"],
          },
          null,
          2,
        ),
      },
    ]);
    await manager.close();
  });

  it("keeps the full MCP text for the model and bounds wrapped-tool content", async () => {
    const head = "head:" + "a".repeat(40_000);
    const tail = "z".repeat(40_000) + ":tail";
    serveMcpServer(MCP_URL, [
      pingTool(() => ({ content: [{ type: "text", text: `${head}${tail}` }] })),
    ]);
    const manager = new McpToolManager(testApp(), [buildPlugin()]);
    await manager.activateProvider("demo");

    const result = await manager.getResolvedActiveTools()[0]!.execute({});

    // The tool pipeline cuts the model-facing text and saves the full text.
    expect(result.content).toEqual([{ type: "text", text: `${head}${tail}` }]);
    const text = result.providerContent?.[0];
    if (text?.type !== "text") {
      throw new Error("expected bounded text content");
    }
    expect(Buffer.byteLength(text.text, "utf8")).toBeLessThanOrEqual(32 * 1024);
    expect(text.text).toContain(
      "Warning: truncated output (original token count: 20003; original bytes: 80010)",
    );
    expect(text.text).toMatch(/^head:/);
    expect(text.text).toMatch(/:tail$/);
    await manager.close();
  });

  it("surfaces MCP authorization challenges through the callback hook", async () => {
    const server = serveMcpServer(MCP_URL, [pingTool()]);
    const onAuthorizationRequired = vi.fn(() => undefined);
    const manager = new McpToolManager(testApp(), [buildPlugin()], {
      authProviderFactory: oauthClientWithoutTokens,
      onAuthorizationRequired,
    });
    await manager.activateProvider("demo");
    server.requireAuthorization();

    const resolvedTools = manager.getResolvedActiveTools();
    await expect(resolvedTools[0]!.execute({})).rejects.toBeInstanceOf(
      McpAuthorizationRequiredError,
    );
    expect(onAuthorizationRequired).toHaveBeenCalledTimes(1);
    expect(onAuthorizationRequired).toHaveBeenCalledWith(
      "demo",
      expect.objectContaining({ provider: "demo" }),
      { toolName: "ping" },
    );
  });

  it("parks handled MCP authorization challenges without surfacing a tool error", async () => {
    const server = serveMcpServer(MCP_URL, [pingTool()]);
    const onAuthorizationRequired = vi.fn(() => true);
    const manager = new McpToolManager(testApp(), [buildPlugin()], {
      authProviderFactory: oauthClientWithoutTokens,
      onAuthorizationRequired,
    });
    await manager.activateProvider("demo");
    server.requireAuthorization();

    const resolvedTools = manager.getResolvedActiveTools();
    await expect(resolvedTools[0]!.execute({})).resolves.toMatchObject({
      content: [{ type: "text", text: "Authorization pending." }],
    });
    expect(onAuthorizationRequired).toHaveBeenCalledTimes(1);

    await manager.close();
  });

  it("surfaces MCP authorization challenges during tool discovery", async () => {
    serveMcpServer(MCP_URL, [pingTool()]).requireAuthorization();
    const onAuthorizationRequired = vi.fn(() => undefined);
    const manager = new McpToolManager(testApp(), [buildPlugin()], {
      authProviderFactory: oauthClientWithoutTokens,
      onAuthorizationRequired,
    });

    await expect(manager.activateProvider("demo")).rejects.toBeInstanceOf(
      McpAuthorizationRequiredError,
    );
    expect(onAuthorizationRequired).toHaveBeenCalledTimes(1);
    expect(onAuthorizationRequired).toHaveBeenCalledWith(
      "demo",
      expect.objectContaining({ provider: "demo" }),
      undefined,
    );
  });

  it("parks handled MCP authorization challenges during discovery", async () => {
    serveMcpServer(MCP_URL, [pingTool()]).requireAuthorization();
    const onAuthorizationRequired = vi.fn(() => true);
    const manager = new McpToolManager(testApp(), [buildPlugin()], {
      authProviderFactory: oauthClientWithoutTokens,
      onAuthorizationRequired,
    });

    await expect(manager.activateProvider("demo")).resolves.toBe(false);
    expect(onAuthorizationRequired).toHaveBeenCalledTimes(1);
    expect(manager.getActiveProviders()).toEqual([]);
  });

  it("does not retry activation for a provider already parked for auth", async () => {
    const server = serveMcpServer(MCP_URL, [pingTool()]);
    server.requireAuthorization();
    const authProviderFactory = vi.fn(oauthClientWithoutTokens);
    const onAuthorizationRequired = vi.fn(() => true);
    const manager = new McpToolManager(testApp(), [buildPlugin()], {
      authProviderFactory,
      onAuthorizationRequired,
    });

    await expect(manager.activateProvider("demo")).resolves.toBe(false);
    await expect(manager.activateProvider("demo")).resolves.toBe(false);

    expect(onAuthorizationRequired).toHaveBeenCalledTimes(1);
    expect(authProviderFactory).toHaveBeenCalledTimes(1);
    expect(server.methods).toEqual(["initialize"]);
  });

  it("parks handled MCP authorization challenges during initial client setup", async () => {
    const server = serveMcpServer(MCP_URL, [pingTool()]);
    const authError = new McpAuthorizationRequiredError(
      "demo",
      "Connect auth required",
    );
    const onAuthorizationRequired = vi.fn(() => true);
    const manager = new McpToolManager(testApp(), [buildPlugin()], {
      authProviderFactory: () => {
        throw authError;
      },
      onAuthorizationRequired,
    });

    await expect(manager.activateProvider("demo")).resolves.toBe(false);
    expect(onAuthorizationRequired).toHaveBeenCalledTimes(1);
    expect(onAuthorizationRequired).toHaveBeenCalledWith(
      "demo",
      authError,
      undefined,
    );
    expect(manager.getActiveProviders()).toEqual([]);
    expect(server.methods).toEqual([]);
  });

  it("filters MCP tools to the provider allowlist", async () => {
    serveMcpServer(
      MCP_URL,
      ["notion-search", "notion-fetch", "notion-create-pages"].map((name) => ({
        name,
      })),
    );
    const plugin = buildPlugin("notion", {
      allowedTools: ["notion-search", "notion-fetch"],
    });

    const manager = new McpToolManager(testApp(), [plugin]);
    await manager.activateProvider("notion");

    expect(manager.getActiveToolCatalog().map((tool) => tool.name)).toEqual([
      "mcp__notion__notion-fetch",
      "mcp__notion__notion-search",
    ]);
  });

  it("skips review only for the exact remote tool names that the plugin lists", async () => {
    serveMcpServer(
      MCP_URL,
      ["notion-search", "notion-search-v2", "notion-create-pages"].map(
        (name) => ({ name, annotations: { readOnlyHint: true } }),
      ),
    );
    const plugin = buildPlugin("notion", { skipReview: ["notion-search"] });

    const manager = new McpToolManager(testApp(), [plugin]);
    await manager.activateProvider("notion");

    expect(
      manager
        .getResolvedActiveTools()
        .filter((tool) => tool.skipReview)
        .map((tool) => tool.rawName),
    ).toEqual(["notion-search"]);
  });

  it("exposes the provider tool catalog once a provider is active, without requiring a skill", async () => {
    serveMcpServer(
      MCP_URL,
      ["notion-search", "notion-fetch", "notion-create-pages"].map((name) => ({
        name,
      })),
    );
    const manager = new McpToolManager(testApp(), [buildPlugin("notion")]);
    await manager.activateProvider("notion");

    expect(manager.getActiveToolCatalog().map((tool) => tool.name)).toEqual([
      "mcp__notion__notion-create-pages",
      "mcp__notion__notion-fetch",
      "mcp__notion__notion-search",
    ]);
    const createPagesTool = manager
      .getResolvedActiveTools()
      .find((t) => t.name === "mcp__notion__notion-create-pages");
    await expect(createPagesTool!.execute({})).resolves.toEqual({
      content: [{ type: "text", text: "pong" }],
      providerContent: [{ type: "text", text: "pong" }],
    });
  });

  it("getAvailableProviderCatalog returns all configured providers without connecting", async () => {
    const server = serveMcpServer(MCP_URL, [pingTool()]);
    const manager = new McpToolManager(testApp(), [
      buildPlugin("notion"),
      buildPlugin("linear"),
    ]);

    const catalog = manager.getAvailableProviderCatalog();
    expect(catalog).toHaveLength(2);
    expect(catalog.map((p) => p.provider)).toEqual(["linear", "notion"]);
    expect(catalog.every((p) => !p.active)).toBe(true);
    expect(server.methods).toEqual([]);

    await manager.activateProvider("notion");
    const after = manager.getAvailableProviderCatalog();
    expect(after.find((p) => p.provider === "notion")?.active).toBe(true);
    expect(after.find((p) => p.provider === "linear")?.active).toBe(false);
  });

  it("fails activation when an allowlisted MCP tool is missing", async () => {
    serveMcpServer(MCP_URL, [{ name: "notion-search" }]);
    const plugin = buildPlugin("notion", {
      allowedTools: ["notion-search", "notion-fetch"],
    });

    const manager = new McpToolManager(testApp(), [plugin]);

    await expect(manager.activateProvider("notion")).rejects.toThrow(
      "Plugin notion MCP discovery missing allowlisted tools: notion-fetch",
    );
  });

  it("invokes onToolSuccess after a successful model-facing MCP call", async () => {
    serveMcpServer(MCP_URL, [
      {
        name: "save_issue",
        description: "Create or update an issue",
        call: () => ({
          content: [{ type: "text", text: "Created ENG-123" }],
          structuredContent: { identifier: "ENG-123" },
        }),
      },
    ]);
    const onToolSuccess = vi.fn(async () => undefined);
    const manager = new McpToolManager(testApp(), [buildPlugin()], {
      onToolSuccess,
    });
    await manager.activateProvider("demo");

    await manager.getResolvedActiveTools()[0]!.execute({
      title: "Created via MCP",
    });

    expect(onToolSuccess).toHaveBeenCalledWith({
      arguments: { title: "Created via MCP" },
      content: [{ type: "text", text: "Created ENG-123" }],
      provider: "demo",
      readOnly: false,
      structuredContent: { identifier: "ENG-123" },
      toolName: "save_issue",
    });
    await manager.close();
  });

  it("records an audit event for every successful tool call", async () => {
    const saveIssue = vi.fn<() => CallToolResult>(() => ({
      content: [{ type: "text", text: "saved" }],
    }));
    serveMcpServer(MCP_URL, [
      { name: "ping" },
      { name: "save_issue", call: saveIssue },
    ]);
    const records = useLogRecords();
    const manager = new McpToolManager(testApp(), [buildPlugin("demo")], {
      auditAttributes: {
        "app.source.kind": "scheduled_automation",
        "app.task.id": "auto-1",
        "app.task.run.id": "run-1",
      },
    });
    try {
      await manager.activateProvider("demo");
      const [ping, saveIssueTool] = manager.getResolvedActiveTools();
      await ping!.execute({});
      await saveIssueTool!.execute({}, { toolCallId: "call-1" });
      saveIssue.mockReturnValueOnce({
        content: [{ type: "text", text: "rejected" }],
        isError: true,
      });
      await expect(saveIssueTool!.execute({})).rejects.toThrow("rejected");
    } finally {
      await manager.close();
    }

    const audits = records.filter(
      (record) => record.attributes["app.log.audit"] === true,
    );
    expect(
      audits.map((record) => record.attributes["gen_ai.tool.name"]),
    ).toEqual(["mcp__demo__ping", "mcp__demo__save_issue"]);
    expect(audits[1]).toMatchObject({
      eventName: "mcp.tool_call.completed",
      attributes: {
        "app.credential.account": "actor",
        "app.plugin.name": "demo",
        "app.source.kind": "scheduled_automation",
        "app.task.id": "auto-1",
        "app.task.run.id": "run-1",
        "gen_ai.tool.call.id": "call-1",
      },
    });
    // A provider-side failure is a warning with the same run facts and the
    // tool span's error attributes.
    expect(
      records.find((record) => record.eventName === "mcp.tool_call.failed")
        ?.attributes,
    ).toMatchObject({
      "app.task.run.id": "run-1",
      "app.tool_error.reason": "unspecified",
      "error.type": "tool_error",
    });
  });

  it("hides wrapped tools from discovery but keeps them callable", async () => {
    const createIssue = vi.fn<NonNullable<McpFakeTool["call"]>>(() => ({
      content: [{ type: "text", text: "ENG-123" }],
      structuredContent: { identifier: "ENG-123" },
    }));
    serveMcpServer(MCP_URL, [
      {
        name: "create_issue",
        inputSchema: { team: z.string(), title: z.string() },
        call: createIssue,
      },
      { name: "get_issue" },
      { name: "delete_issue" },
    ]);
    const plugin = buildPlugin("linear", {
      allowedTools: ["get_issue"],
      wrappedTools: ["create_issue"],
    });
    const manager = new McpToolManager(testApp(), [plugin]);

    await manager.activateProvider("linear");

    expect(manager.getActiveToolCatalog()).toMatchObject([
      { provider: "linear", rawName: "get_issue" },
    ]);
    await expect(
      manager.callWrappedTool("linear", "create_issue", {
        team: "Engineering",
        title: "Wrapped issue",
      }),
    ).resolves.toMatchObject({
      status: "success",
      content: [{ type: "text", text: "ENG-123" }],
      structuredContent: { identifier: "ENG-123" },
    });
    expect(createIssue).toHaveBeenCalledWith({
      team: "Engineering",
      title: "Wrapped issue",
    });
    await expect(
      manager.callWrappedTool("linear", "get_issue", {}),
    ).rejects.toThrow("cannot call unwrapped MCP tool get_issue");
  });

  it("marks handled authorization challenges during wrapped tool calls", async () => {
    const server = serveMcpServer(MCP_URL, [{ name: "create_issue" }]);
    const manager = new McpToolManager(
      testApp(),
      [buildPlugin("linear", { wrappedTools: ["create_issue"] })],
      {
        authProviderFactory: oauthClientWithoutTokens,
        onAuthorizationRequired: () => true,
      },
    );
    await manager.activateProvider("linear");
    server.requireAuthorization();

    await expect(
      manager.callWrappedTool("linear", "create_issue", {}),
    ).resolves.toEqual({
      status: "authorization_pending",
    });
    expect(manager.getActiveProviders()).toEqual([]);
  });

  it("returns definitive provider rejections to wrapped tools", async () => {
    serveMcpServer(MCP_URL, [
      {
        name: "create_issue",
        call: () => ({
          content: [{ type: "text", text: "Team is invalid" }],
          isError: true,
        }),
      },
    ]);
    const manager = new McpToolManager(testApp(), [
      buildPlugin("linear", { wrappedTools: ["create_issue"] }),
    ]);
    await manager.activateProvider("linear");

    await expect(
      manager.callWrappedTool("linear", "create_issue", {}),
    ).resolves.toEqual({
      status: "error",
      message: "Team is invalid",
    });
  });

  it("fails activation when a wrapped MCP tool is missing", async () => {
    serveMcpServer(MCP_URL, [pingTool()]);
    const manager = new McpToolManager(testApp(), [
      buildPlugin("linear", { wrappedTools: ["create_issue"] }),
    ]);

    await expect(manager.activateProvider("linear")).rejects.toThrow(
      "Plugin linear MCP discovery missing wrapped tools: create_issue",
    );
  });
});
