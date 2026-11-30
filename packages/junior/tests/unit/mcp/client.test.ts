import { getAppContext } from "@/app/context";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { useAppContext } from "../../fixtures/app-context";

const {
  callToolMock,
  closeMock,
  connectMock,
  listToolsMock,
  setSpanAttributesMock,
  transportOptions,
} = vi.hoisted(() => ({
  callToolMock: vi.fn(),
  closeMock: vi.fn(),
  connectMock: vi.fn(),
  listToolsMock: vi.fn(),
  setSpanAttributesMock: vi.fn(),
  transportOptions: [] as Array<Record<string, unknown>>,
}));

vi.mock("@modelcontextprotocol/sdk/client/auth.js", () => {
  class UnauthorizedError extends Error {
    constructor(message?: string) {
      super(message ?? "Unauthorized");
      this.name = "UnauthorizedError";
    }
  }

  return {
    UnauthorizedError,
  };
});

vi.mock("@modelcontextprotocol/sdk/client/streamableHttp.js", () => {
  class StreamableHTTPError extends Error {
    readonly code: number | undefined;

    constructor(code: number | undefined, message: string | undefined) {
      super(`Streamable HTTP error: ${message}`);
      this.code = code;
      this.name = "StreamableHTTPError";
    }
  }

  class StreamableHTTPClientTransport {
    fetch?: typeof fetch | undefined;
    protocolVersion?: string;
    sessionId?: string | undefined;

    constructor(
      _url: URL,
      options?: {
        fetch?: typeof fetch;
        sessionId?: string;
      },
    ) {
      this.fetch = options?.fetch;
      this.sessionId = options?.sessionId;
      transportOptions.push({ ...(options ?? {}) });
    }

    async close() {
      return await closeMock();
    }

    setProtocolVersion(version: string) {
      this.protocolVersion = version;
    }
  }

  return {
    StreamableHTTPClientTransport,
    StreamableHTTPError,
  };
});

vi.mock("@modelcontextprotocol/sdk/client", () => ({
  Client: class Client {
    private transport?: { sessionId?: string };

    constructor() {}

    async connect(transport: { sessionId?: string }) {
      this.transport = transport;
      return await connectMock(transport);
    }

    async listTools(args?: unknown) {
      return await listToolsMock(this.transport, args);
    }

    async callTool(args: unknown) {
      return await callToolMock(this.transport, args);
    }
  },
}));

vi.mock("@/chat/logging", () => ({
  setSpanAttributes: setSpanAttributesMock,
}));

import { UnauthorizedError } from "@modelcontextprotocol/sdk/client/auth.js";
import { StreamableHTTPError } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import {
  McpAuthorizationRequiredError,
  PluginMcpClient,
} from "@/chat/mcp/client";
import { McpProviderError } from "@/chat/mcp/errors";

function buildPlugin() {
  return {
    dir: "/tmp/plugins/notion",
    skillsDir: "/tmp/plugins/notion/skills",
    manifest: {
      name: "notion",
      displayName: "Notion",
      description: "Notion MCP",
      configKeys: [],
      mcp: {
        transport: "http" as const,
        url: "https://mcp.notion.com/mcp",
      },
    },
  };
}

function buildAuthProvider() {
  return {
    getMcpServerSessionId: vi.fn<() => Promise<string | undefined>>(),
    saveMcpServerSessionId:
      vi.fn<(sessionId: string | undefined) => Promise<void>>(),
    redirectUrl: "https://junior.example.com/api/oauth/callback/mcp/notion",
    clientMetadata: {
      client_name: "Junior MCP Client",
      redirect_uris: [
        "https://junior.example.com/api/oauth/callback/mcp/notion",
      ],
      grant_types: ["authorization_code", "refresh_token"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
    state: vi.fn(async () => "auth-state"),
    clientInformation: vi.fn(async () => undefined),
    saveClientInformation: vi.fn(async () => undefined),
    tokens: vi.fn(async () => undefined),
    saveTokens: vi.fn(async () => undefined),
    redirectToAuthorization: vi.fn(async () => undefined),
    saveCodeVerifier: vi.fn(async () => undefined),
    codeVerifier: vi.fn(async () => "code-verifier"),
  } satisfies OAuthClientProvider & {
    getMcpServerSessionId: () => Promise<string | undefined>;
    saveMcpServerSessionId: (sessionId: string | undefined) => Promise<void>;
  };
}

useAppContext();

describe("PluginMcpClient", () => {
  beforeEach(() => {
    callToolMock.mockReset();
    closeMock.mockReset();
    closeMock.mockResolvedValue(undefined);
    connectMock.mockReset();
    listToolsMock.mockReset();
    setSpanAttributesMock.mockReset();
    transportOptions.length = 0;
  });

  it("shares one connection across concurrent operations", async () => {
    const authProvider = buildAuthProvider();
    authProvider.getMcpServerSessionId.mockResolvedValue(undefined);
    authProvider.saveMcpServerSessionId.mockResolvedValue(undefined);
    let finishConnect: (() => void) | undefined;
    connectMock.mockImplementation(
      async () =>
        await new Promise<void>((resolve) => {
          finishConnect = resolve;
        }),
    );
    listToolsMock.mockResolvedValue({ tools: [], nextCursor: undefined });

    const client = new PluginMcpClient(getAppContext(), buildPlugin(), {
      authProvider,
    });
    const first = client.listTools();
    const second = client.listTools();

    await vi.waitFor(() => expect(connectMock).toHaveBeenCalledTimes(1));
    finishConnect?.();
    await expect(Promise.all([first, second])).resolves.toEqual([[], []]);
    expect(transportOptions).toHaveLength(1);
  });

  it("reuses and refreshes host-managed MCP server session ids", async () => {
    const authProvider = buildAuthProvider();
    authProvider.getMcpServerSessionId.mockResolvedValue("stored-session");
    authProvider.saveMcpServerSessionId.mockResolvedValue(undefined);
    connectMock.mockImplementation(
      async (transport: { sessionId?: string }) => {
        transport.sessionId = "server-session";
      },
    );
    listToolsMock.mockResolvedValue({
      tools: [
        {
          name: "notion-search",
          title: "Search",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      nextCursor: undefined,
    });

    const client = new PluginMcpClient(getAppContext(), buildPlugin(), {
      authProvider,
    });

    await expect(client.listTools()).resolves.toHaveLength(1);
    expect(transportOptions[0]).toMatchObject({ sessionId: "stored-session" });
    expect(authProvider.saveMcpServerSessionId).toHaveBeenCalledWith(
      "server-session",
    );
  });

  it("persists the server-issued MCP session before surfacing an auth challenge", async () => {
    const authProvider = buildAuthProvider();
    authProvider.getMcpServerSessionId.mockResolvedValue(undefined);
    authProvider.saveMcpServerSessionId.mockResolvedValue(undefined);
    connectMock.mockImplementation(
      async (transport: { sessionId?: string }) => {
        transport.sessionId = "auth-session";
        throw new UnauthorizedError("auth required");
      },
    );

    const client = new PluginMcpClient(getAppContext(), buildPlugin(), {
      authProvider,
    });

    await expect(client.listTools()).rejects.toBeInstanceOf(
      McpAuthorizationRequiredError,
    );
    expect(authProvider.saveMcpServerSessionId).toHaveBeenCalledWith(
      "auth-session",
    );
  });

  it("sanitizes raw 401 transport failures without treating them as auth challenges", async () => {
    const authProvider = buildAuthProvider();
    authProvider.getMcpServerSessionId.mockResolvedValue(undefined);
    authProvider.saveMcpServerSessionId.mockResolvedValue(undefined);
    const providerText = "SENSITIVE_CANARY";
    const closeProviderText = "SENSITIVE_CLOSE_CANARY";
    connectMock.mockRejectedValueOnce(
      new StreamableHTTPError(401, providerText),
    );
    closeMock.mockRejectedValueOnce(new Error(closeProviderText));

    const client = new PluginMcpClient(getAppContext(), buildPlugin(), {
      authProvider,
    });
    const error = await client.listTools().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(McpProviderError);
    expect(error).toMatchObject({
      phase: "connect",
      provider: "notion",
      resourceHost: "mcp.notion.com",
      status: 401,
    });
    expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain(providerText);
    expect(JSON.stringify(error)).not.toContain(closeProviderText);
    expect((error as Error).message).not.toContain(providerText);
    expect((error as Error).message).not.toContain(closeProviderText);
  });

  it("keeps MCP provider status scoped to each concurrent operation", async () => {
    const authProvider = buildAuthProvider();
    authProvider.getMcpServerSessionId.mockResolvedValue(undefined);
    authProvider.saveMcpServerSessionId.mockResolvedValue(undefined);
    connectMock.mockResolvedValue(undefined);
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      return new Response("provider failed", {
        status: url.includes("first") ? 503 : 429,
      });
    });
    let firstFetched: (() => void) | undefined;
    const firstFetchDone = new Promise<void>((resolve) => {
      firstFetched = resolve;
    });
    let releaseFirst: (() => void) | undefined;
    const releaseFirstError = new Promise<void>((resolve) => {
      releaseFirst = resolve;
    });

    callToolMock.mockImplementation(
      async (
        transport: { fetch?: typeof fetch } | undefined,
        args: { name: string },
      ) => {
        if (!transport?.fetch) {
          throw new Error("missing fetch");
        }
        if (args.name === "first") {
          await transport.fetch("https://mcp.notion.com/first");
          firstFetched?.();
          await releaseFirstError;
          throw new Error("first failed");
        }

        await firstFetchDone;
        await transport.fetch("https://mcp.notion.com/second");
        releaseFirst?.();
        throw new Error("second failed");
      },
    );

    const client = new PluginMcpClient(getAppContext(), buildPlugin(), {
      authProvider,
      fetch: fetchMock,
    });

    const [first, second] = await Promise.allSettled([
      client.callTool("first", undefined),
      client.callTool("second", undefined),
    ]);

    expect(first).toMatchObject({
      status: "rejected",
      reason: expect.objectContaining({ status: 503 }),
    });
    expect(second).toMatchObject({
      status: "rejected",
      reason: expect.objectContaining({ status: 429 }),
    });
  });

  it("sanitizes transport close failures before cleanup telemetry", async () => {
    const authProvider = buildAuthProvider();
    authProvider.getMcpServerSessionId.mockResolvedValue(undefined);
    authProvider.saveMcpServerSessionId.mockResolvedValue(undefined);
    connectMock.mockResolvedValue(undefined);
    listToolsMock.mockResolvedValue({ tools: [], nextCursor: undefined });
    const providerText = "SENSITIVE_CLOSE_CANARY";
    closeMock.mockRejectedValueOnce(new Error(providerText));

    const client = new PluginMcpClient(getAppContext(), buildPlugin(), {
      authProvider,
    });
    await client.listTools();
    const error = await client.close().catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(McpProviderError);
    expect(error).toMatchObject({
      phase: "close",
      provider: "notion",
      resourceHost: "mcp.notion.com",
    });
    expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
    expect(JSON.stringify(error)).not.toContain(providerText);
    expect((error as Error).message).not.toContain(providerText);
  });

  it("sends an empty arguments object for no-argument MCP tool calls", async () => {
    const authProvider = buildAuthProvider();
    authProvider.getMcpServerSessionId.mockResolvedValue(undefined);
    authProvider.saveMcpServerSessionId.mockResolvedValue(undefined);
    connectMock.mockImplementation(
      async (transport: {
        sessionId?: string;
        setProtocolVersion: (version: string) => void;
      }) => {
        transport.sessionId = "server-session";
        transport.setProtocolVersion("2025-11-25");
      },
    );
    callToolMock.mockResolvedValue({ content: [{ type: "text", text: "ok" }] });

    const client = new PluginMcpClient(getAppContext(), buildPlugin(), {
      authProvider,
    });

    await expect(client.callTool("notion-search", undefined)).resolves.toEqual({
      content: [{ type: "text", text: "ok" }],
    });
    expect(callToolMock).toHaveBeenCalledWith(expect.anything(), {
      name: "notion-search",
      arguments: {},
    });
    expect(setSpanAttributesMock).toHaveBeenCalledWith({
      "mcp.method.name": "tools/call",
      "gen_ai.operation.name": "execute_tool",
      "mcp.session.id": "server-session",
      "mcp.protocol.version": "2025-11-25",
      "server.address": "mcp.notion.com",
      "server.port": 443,
      "network.protocol.name": "http",
      "network.transport": "tcp",
    });
  });

  it("clears a stale MCP server session and retries once with a fresh transport", async () => {
    const authProvider = buildAuthProvider();
    authProvider.getMcpServerSessionId
      .mockResolvedValueOnce("stale-session")
      .mockResolvedValue(undefined);
    authProvider.saveMcpServerSessionId.mockResolvedValue(undefined);
    closeMock.mockRejectedValueOnce(new Error("SENSITIVE_CLOSE_CANARY"));
    connectMock
      .mockRejectedValueOnce(new StreamableHTTPError(400, "Session not found"))
      .mockImplementationOnce(async (transport: { sessionId?: string }) => {
        transport.sessionId = "fresh-session";
      });
    listToolsMock.mockResolvedValue({
      tools: [
        {
          name: "notion-search",
          title: "Search",
          inputSchema: { type: "object", properties: {} },
        },
      ],
      nextCursor: undefined,
    });

    const client = new PluginMcpClient(getAppContext(), buildPlugin(), {
      authProvider,
    });

    await expect(client.listTools()).resolves.toHaveLength(1);
    expect(closeMock).toHaveBeenCalledTimes(1);
    expect(authProvider.saveMcpServerSessionId).toHaveBeenCalledWith(undefined);
    expect(transportOptions).toEqual([
      expect.objectContaining({
        authProvider,
        fetch: expect.any(Function),
        sessionId: "stale-session",
      }),
      expect.objectContaining({
        authProvider,
        fetch: expect.any(Function),
      }),
    ]);
  });

  it("drops cached listed tools when session recovery rebuilds the client", async () => {
    const authProvider = buildAuthProvider();
    authProvider.getMcpServerSessionId
      .mockResolvedValueOnce("stale-session")
      .mockResolvedValue(undefined);
    authProvider.saveMcpServerSessionId.mockResolvedValue(undefined);
    connectMock.mockImplementation(async () => undefined);
    listToolsMock
      .mockResolvedValueOnce({
        tools: [
          {
            name: "notion-search",
            title: "Search",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        nextCursor: undefined,
      })
      .mockResolvedValueOnce({
        tools: [
          {
            name: "notion-query",
            title: "Query",
            inputSchema: { type: "object", properties: {} },
          },
        ],
        nextCursor: undefined,
      });
    callToolMock
      .mockRejectedValueOnce(new StreamableHTTPError(404, "Session not found"))
      .mockResolvedValueOnce({ content: [{ type: "text", text: "ok" }] });

    const client = new PluginMcpClient(getAppContext(), buildPlugin(), {
      authProvider,
    });

    await expect(client.listTools()).resolves.toEqual([
      expect.objectContaining({ name: "notion-search" }),
    ]);
    await expect(client.callTool("notion-search", undefined)).resolves.toEqual({
      content: [{ type: "text", text: "ok" }],
    });
    expect(callToolMock).toHaveBeenNthCalledWith(1, expect.anything(), {
      name: "notion-search",
      arguments: {},
    });
    expect(callToolMock).toHaveBeenNthCalledWith(2, expect.anything(), {
      name: "notion-search",
      arguments: {},
    });
    await expect(client.listTools()).resolves.toEqual([
      expect.objectContaining({ name: "notion-query" }),
    ]);
  });
});
