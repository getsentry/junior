import { http, HttpResponse } from "msw";
import { describe, expect, it, vi } from "vitest";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import {
  McpAuthorizationRequiredError,
  PluginMcpClient,
} from "@/chat/mcp/client";
import { McpProviderError } from "@/chat/mcp/errors";
import { useAppContext } from "../../fixtures/app-context";
import {
  mcpServerResponse,
  type McpFakeTool,
} from "../../msw/handlers/mcp-handshake";
import { mswServer } from "../../msw/server";

const MCP_ORIGIN = "https://mcp.notion.com";
const MCP_URL = `${MCP_ORIGIN}/mcp`;
const RESOURCE_METADATA_URL = `${MCP_ORIGIN}/.well-known/oauth-protected-resource/mcp`;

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
        url: MCP_URL,
      },
    },
  };
}

function buildAuthProvider(storedSessionIds: Array<string | undefined> = []) {
  return {
    getMcpServerSessionId: vi.fn(async () => storedSessionIds.shift()),
    saveMcpServerSessionId: vi.fn(
      async (_sessionId: string | undefined) => undefined,
    ),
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
    clientInformation: vi.fn(async () => ({ client_id: "junior-client" })),
    saveClientInformation: vi.fn(async () => undefined),
    tokens: vi.fn<OAuthClientProvider["tokens"]>(async () => undefined),
    saveTokens: vi.fn(async () => undefined),
    redirectToAuthorization: vi.fn(async () => undefined),
    saveCodeVerifier: vi.fn(async () => undefined),
    codeVerifier: vi.fn(async () => "code-verifier"),
  } satisfies OAuthClientProvider & {
    getMcpServerSessionId: () => Promise<string | undefined>;
    saveMcpServerSessionId: (sessionId: string | undefined) => Promise<void>;
  };
}

interface McpRequest {
  method: string;
  sessionId: string | null;
  params?: Record<string, unknown>;
}

/**
 * Serve the Notion MCP server through MSW. `initialize` issues the next of
 * `issuedSessionIds`, and a request for a session the server does not know
 * gets a 404, as Streamable HTTP servers answer. `tools` can change between
 * calls. Records each JSON-RPC request.
 */
function serveNotionMcp(options: {
  tools?: () => readonly McpFakeTool[];
  knownSessionIds?: string[];
  issuedSessionIds?: string[];
  beforeInitialize?: () => Promise<void>;
  respond?: (message: McpRequest) => Response | undefined;
}) {
  const sessions = new Set(options.knownSessionIds);
  const issued = [...(options.issuedSessionIds ?? [])];
  const requests: McpRequest[] = [];
  mswServer.use(
    http.get(MCP_URL, () => new HttpResponse(null, { status: 405 })),
    http.post(MCP_URL, async ({ request }) => {
      const message = (await request.clone().json()) as {
        id?: unknown;
        method: string;
        params?: Record<string, unknown>;
      };
      const sessionId = request.headers.get("mcp-session-id");
      const recorded = {
        method: message.method,
        sessionId,
        ...(message.params ? { params: message.params } : undefined),
      };
      requests.push(recorded);
      const scripted = options.respond?.(recorded);
      if (scripted) return scripted;
      if (sessionId && !sessions.has(sessionId)) {
        return HttpResponse.json(
          {
            jsonrpc: "2.0",
            id: message.id ?? null,
            error: { code: -32001, message: "Session not found" },
          },
          { status: 404 },
        );
      }
      if (message.method === "initialize") {
        await options.beforeInitialize?.();
      }
      const response = await mcpServerResponse(
        request,
        "notion",
        options.tools?.() ?? [],
      );
      const newSessionId =
        message.method === "initialize" ? issued.shift() : undefined;
      if (!newSessionId) return response;
      sessions.add(newSessionId);
      const headers = new Headers(response.headers);
      headers.set("mcp-session-id", newSessionId);
      return new Response(response.body, {
        status: response.status,
        headers,
      });
    }),
    http.get(RESOURCE_METADATA_URL, () =>
      HttpResponse.json({
        resource: MCP_URL,
        authorization_servers: [MCP_ORIGIN],
      }),
    ),
    http.get(`${MCP_ORIGIN}/.well-known/oauth-authorization-server`, () =>
      HttpResponse.json({
        issuer: MCP_ORIGIN,
        authorization_endpoint: `${MCP_ORIGIN}/authorize`,
        token_endpoint: `${MCP_ORIGIN}/token`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
      }),
    ),
    http.post(`${MCP_ORIGIN}/token`, () =>
      HttpResponse.json({
        access_token: "refreshed-access-token",
        token_type: "Bearer",
      }),
    ),
  );
  return {
    /** Each JSON-RPC request, in order. */
    requests,
    /** The server forgets `sessionId`, as when a session expires. */
    expire: (sessionId: string) => sessions.delete(sessionId),
  };
}

/** A 401 that points to the server's OAuth metadata. */
function unauthorizedResponse(body: string | null, sessionId?: string) {
  return new HttpResponse(body, {
    status: 401,
    headers: {
      "WWW-Authenticate": `Bearer resource_metadata="${RESOURCE_METADATA_URL}"`,
      ...(sessionId ? { "mcp-session-id": sessionId } : undefined),
    },
  });
}

const NOTION_SEARCH: McpFakeTool = {
  name: "notion-search",
  title: "Search",
};

const testApp = useAppContext();

describe("PluginMcpClient", () => {
  it("shares one connection across concurrent operations", async () => {
    let initializing = () => {};
    const initializeStarted = new Promise<void>((resolve) => {
      initializing = resolve;
    });
    let finishInitialize = () => {};
    const initializeFinished = new Promise<void>((resolve) => {
      finishInitialize = resolve;
    });
    const server = serveNotionMcp({
      tools: () => [NOTION_SEARCH],
      issuedSessionIds: ["server-session"],
      beforeInitialize: async () => {
        initializing();
        await initializeFinished;
      },
    });

    const client = new PluginMcpClient(testApp(), buildPlugin(), {
      authProvider: buildAuthProvider(),
    });
    const first = client.listTools();
    const second = client.listTools();

    await initializeStarted;
    finishInitialize();
    const [firstTools, secondTools] = await Promise.all([first, second]);
    expect([firstTools, secondTools].map((tools) => tools.length)).toEqual([
      1, 1,
    ]);
    expect(
      server.requests.filter((request) => request.method === "initialize"),
    ).toHaveLength(1);
  });

  it("reuses a stored MCP server session id", async () => {
    const server = serveNotionMcp({
      tools: () => [NOTION_SEARCH],
      knownSessionIds: ["stored-session"],
    });
    const authProvider = buildAuthProvider(["stored-session"]);

    const client = new PluginMcpClient(testApp(), buildPlugin(), {
      authProvider,
    });

    await expect(client.listTools()).resolves.toHaveLength(1);
    expect(server.requests).toEqual([
      { method: "tools/list", sessionId: "stored-session" },
    ]);
    expect(authProvider.saveMcpServerSessionId).toHaveBeenCalledWith(
      "stored-session",
    );
  });

  it("persists the server-issued MCP session before surfacing an auth challenge", async () => {
    serveNotionMcp({
      respond: ({ method }) =>
        method === "initialize"
          ? unauthorizedResponse(null, "auth-session")
          : undefined,
    });
    const authProvider = buildAuthProvider();

    const client = new PluginMcpClient(testApp(), buildPlugin(), {
      authProvider,
    });

    await expect(client.listTools()).rejects.toBeInstanceOf(
      McpAuthorizationRequiredError,
    );
    expect(authProvider.redirectToAuthorization).toHaveBeenCalledOnce();
    expect(authProvider.saveMcpServerSessionId).toHaveBeenCalledWith(
      "auth-session",
    );
  });

  it("sanitizes raw 401 transport failures without treating them as auth challenges", async () => {
    const providerText = "SENSITIVE_CANARY";
    // The server rejects the token that the refresh just issued.
    serveNotionMcp({ respond: () => unauthorizedResponse(providerText) });
    const authProvider = buildAuthProvider();
    authProvider.tokens.mockResolvedValue({
      access_token: "expired-access-token",
      refresh_token: "refresh-token",
      token_type: "Bearer",
    });

    const client = new PluginMcpClient(testApp(), buildPlugin(), {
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
    expect((error as Error).message).not.toContain(providerText);
    expect(authProvider.redirectToAuthorization).not.toHaveBeenCalled();
  });

  it("keeps MCP provider status scoped to each concurrent operation", async () => {
    serveNotionMcp({ issuedSessionIds: ["server-session"] });
    let secondFetched = () => {};
    const secondFetchDone = new Promise<void>((resolve) => {
      secondFetched = resolve;
    });
    // The first call's error body ends only after the second call has its
    // status, so a status shared between calls would report 429 for both.
    const providerFetch: typeof fetch = async (input, init) => {
      const body = typeof init?.body === "string" ? init.body : "";
      if (body.includes('"name":"first"')) {
        const encoder = new TextEncoder();
        return new Response(
          new ReadableStream({
            async start(controller) {
              await secondFetchDone;
              controller.enqueue(encoder.encode("provider failed"));
              controller.close();
            },
          }),
          { status: 503 },
        );
      }
      if (body.includes('"name":"second"')) {
        secondFetched();
        return new Response("provider failed", { status: 429 });
      }
      return await fetch(input, init);
    };

    const client = new PluginMcpClient(testApp(), buildPlugin(), {
      authProvider: buildAuthProvider(),
      fetch: providerFetch,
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

  it("sends an empty arguments object for no-argument MCP tool calls", async () => {
    const server = serveNotionMcp({
      tools: () => [
        {
          ...NOTION_SEARCH,
          call: () => ({ content: [{ type: "text", text: "ok" }] }),
        },
      ],
      issuedSessionIds: ["server-session"],
    });

    const client = new PluginMcpClient(testApp(), buildPlugin(), {
      authProvider: buildAuthProvider(),
    });

    await expect(client.callTool("notion-search", undefined)).resolves.toEqual({
      content: [{ type: "text", text: "ok" }],
    });
    expect(
      server.requests.find((request) => request.method === "tools/call"),
    ).toMatchObject({
      params: { name: "notion-search", arguments: {} },
    });
  });

  it("clears a stale MCP server session and retries once with a fresh session", async () => {
    const server = serveNotionMcp({
      tools: () => [NOTION_SEARCH],
      issuedSessionIds: ["fresh-session"],
    });
    const authProvider = buildAuthProvider(["stale-session"]);

    const client = new PluginMcpClient(testApp(), buildPlugin(), {
      authProvider,
    });

    await expect(client.listTools()).resolves.toHaveLength(1);
    expect(
      server.requests.map(({ method, sessionId }) => [method, sessionId]),
    ).toEqual([
      ["tools/list", "stale-session"],
      ["initialize", null],
      ["notifications/initialized", "fresh-session"],
      ["tools/list", "fresh-session"],
    ]);
    expect(authProvider.saveMcpServerSessionId).toHaveBeenCalledWith(undefined);
    expect(authProvider.saveMcpServerSessionId).toHaveBeenLastCalledWith(
      "fresh-session",
    );
  });

  it("drops cached listed tools when session recovery rebuilds the client", async () => {
    let tools: McpFakeTool[] = [NOTION_SEARCH];
    const server = serveNotionMcp({
      tools: () => tools,
      knownSessionIds: ["stale-session"],
      issuedSessionIds: ["fresh-session"],
    });

    const client = new PluginMcpClient(testApp(), buildPlugin(), {
      authProvider: buildAuthProvider(["stale-session"]),
    });

    await expect(client.listTools()).resolves.toEqual([
      expect.objectContaining({ name: "notion-search" }),
    ]);
    server.expire("stale-session");
    tools = [{ name: "notion-query", title: "Query" }, NOTION_SEARCH];
    await expect(client.callTool("notion-search", undefined)).resolves.toEqual({
      content: [{ type: "text", text: "pong" }],
    });
    expect(
      server.requests
        .filter((request) => request.method === "tools/call")
        .map(({ sessionId, params }) => [sessionId, params]),
    ).toEqual([
      ["stale-session", { name: "notion-search", arguments: {} }],
      ["fresh-session", { name: "notion-search", arguments: {} }],
    ]);
    await expect(client.listTools()).resolves.toEqual([
      expect.objectContaining({ name: "notion-query" }),
      expect.objectContaining({ name: "notion-search" }),
    ]);
  });
});
