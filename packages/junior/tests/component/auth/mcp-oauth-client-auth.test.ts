import type { AppContext } from "@/app/context";
import path from "node:path";
import { http, HttpResponse } from "msw";
import { beforeEach, describe, expect, it } from "vitest";
import {
  getMcpAuthSession,
  getMcpStoredOAuthCredentials,
  putMcpStoredOAuthCredentials,
} from "@/chat/mcp/auth-store";
import {
  McpAuthorizationRequiredError,
  PluginMcpClient,
} from "@/chat/mcp/client";
import {
  createMcpOAuthClientProvider,
  finalizeMcpAuthorization,
} from "@/chat/mcp/oauth";
import { createTestAppContext } from "../../fixtures/app-context";
import {
  mcpHandshakeResponse,
  type McpJsonRpcMessage,
} from "../../msw/handlers/mcp-handshake";
import { mswServer } from "../../msw/server";

const PLUGIN_ROOT = path.resolve(
  import.meta.dirname,
  "../../fixtures/plugins/oauth-client-mcp",
);
const PROVIDER = "oauth-client-mcp";
const ORIGIN = "https://oauth-client-mcp.example.test";
const MCP_URL = `${ORIGIN}/mcp`;
const AUTH_ORIGIN = "https://auth.oauth-client-mcp.example.test";
const CLIENT_ID = "pre-registered-client";
const CLIENT_SECRET = "pre-registered-secret";
const AUTHORIZATION_CODE = "authorization-code";
const ACCESS_TOKEN = "access-token";

function useOAuthClientMcpServer(
  scopes: { code?: string; refresh?: string } = {},
) {
  const tokenRequests: Request[] = [];
  let accessToken: string | undefined = ACCESS_TOKEN;
  let refreshToken = "refresh-token";
  mswServer.use(
    http.get(MCP_URL, () => new HttpResponse(null, { status: 405 })),
    http.post(MCP_URL, async ({ request }) => {
      if (
        !accessToken ||
        request.headers.get("authorization") !== `Bearer ${accessToken}`
      ) {
        return new HttpResponse(null, {
          status: 401,
          headers: {
            "WWW-Authenticate": `Bearer resource_metadata="${ORIGIN}/.well-known/oauth-protected-resource/mcp"`,
          },
        });
      }
      return mcpHandshakeResponse(
        (await request.json()) as McpJsonRpcMessage,
        PROVIDER,
      );
    }),
    http.get(
      `${ORIGIN}/.well-known/oauth-protected-resource/mcp`,
      () =>
        new HttpResponse("OAuth metadata moved", {
          status: 307,
          headers: { location: "/oauth-resource-metadata" },
        }),
    ),
    http.get(`${ORIGIN}/oauth-resource-metadata`, () =>
      HttpResponse.json({
        resource: MCP_URL,
        authorization_servers: [AUTH_ORIGIN],
        scopes_supported: ["docs", "docs.readonly"],
      }),
    ),
    http.get(`${AUTH_ORIGIN}/.well-known/oauth-authorization-server`, () =>
      HttpResponse.json({
        issuer: AUTH_ORIGIN,
        authorization_endpoint: `${AUTH_ORIGIN}/authorize`,
        token_endpoint: `${AUTH_ORIGIN}/token`,
        response_types_supported: ["code"],
        code_challenge_methods_supported: ["S256"],
        token_endpoint_auth_methods_supported: ["client_secret_basic"],
      }),
    ),
    http.post(
      `${AUTH_ORIGIN}/token`,
      () =>
        new HttpResponse("Token endpoint moved", {
          status: 307,
          headers: { location: "/token/exchange" },
        }),
    ),
    http.post(`${AUTH_ORIGIN}/token/exchange`, async ({ request }) => {
      tokenRequests.push(request.clone());
      const params = new URLSearchParams(await request.text());
      const clientAuth = `Basic ${btoa(`${CLIENT_ID}:${CLIENT_SECRET}`)}`;
      const refreshing = params.get("grant_type") === "refresh_token";
      if (
        request.headers.get("authorization") !== clientAuth ||
        (refreshing
          ? params.get("refresh_token") !== refreshToken
          : params.get("code") !== AUTHORIZATION_CODE)
      ) {
        return HttpResponse.json({ error: "invalid_client" }, { status: 401 });
      }
      if (refreshing) {
        accessToken = "refreshed-access-token";
        refreshToken = "rotated-refresh-token";
      }
      const scope = refreshing ? scopes.refresh : scopes.code;
      return HttpResponse.json({
        access_token: accessToken,
        token_type: "Bearer",
        expires_in: 3600,
        refresh_token: refreshToken,
        ...(scope ? { scope } : undefined),
      });
    }),
  );
  return {
    tokenRequests,
    expireAccessToken: () => {
      accessToken = undefined;
    },
  };
}

describe("pre-registered MCP OAuth client", () => {
  let app: AppContext;

  beforeEach(() => {
    app = createTestAppContext({
      env: {
        JUNIOR_BASE_URL: "https://junior.example.com",
        OAUTH_CLIENT_MCP_CLIENT_ID: CLIENT_ID,
        OAUTH_CLIENT_MCP_CLIENT_SECRET: CLIENT_SECRET,
      },
      paths: { pluginRoots: [PLUGIN_ROOT] },
    });
  });

  it("authorizes and refreshes with the configured client and a separate authorization server", async () => {
    const server = useOAuthClientMcpServer();
    const plugin = app.catalog.getDefinition(PROVIDER);
    if (!plugin) throw new Error(`Missing ${PROVIDER} fixture plugin`);
    const connect = async () =>
      new PluginMcpClient(app, plugin, {
        authProvider: await createMcpOAuthClientProvider(app, {
          provider: PROVIDER,
          threadId: "conversation-1",
          sessionId: "turn-1",
          userId: "U123",
          userMessage: "read my doc",
        }),
      });

    const authProvider = await createMcpOAuthClientProvider(app, {
      provider: PROVIDER,
      threadId: "conversation-1",
      sessionId: "turn-1",
      userId: "U123",
      userMessage: "read my doc",
    });
    const unauthorized = new PluginMcpClient(app, plugin, {
      authProvider,
    });
    try {
      await expect(unauthorized.listTools()).rejects.toBeInstanceOf(
        McpAuthorizationRequiredError,
      );
    } finally {
      await unauthorized.close();
    }

    const session = await getMcpAuthSession(app, authProvider.authSessionId);
    const authorizationUrl = new URL(session?.authorizationUrl ?? "");
    expect(authorizationUrl.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(authorizationUrl.searchParams.get("scope")).toBe("docs.readonly");
    expect(authorizationUrl.searchParams.get("access_type")).toBe("offline");

    await finalizeMcpAuthorization(
      app,
      PROVIDER,
      authProvider.authSessionId,
      AUTHORIZATION_CODE,
    );
    expect(server.tokenRequests).toHaveLength(1);

    const authorized = await connect();
    try {
      const tools = await authorized.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["status"]);
    } finally {
      await authorized.close();
    }

    server.expireAccessToken();
    const refreshed = await connect();
    try {
      const tools = await refreshed.listTools();
      expect(tools.map((tool) => tool.name)).toEqual(["status"]);
    } finally {
      await refreshed.close();
    }
    expect(server.tokenRequests).toHaveLength(2);
    const refreshRequest = server.tokenRequests[1]!;
    expect(refreshRequest.url).toBe(`${AUTH_ORIGIN}/token/exchange`);
    expect(refreshRequest.headers.get("authorization")).toBe(
      `Basic ${btoa(`${CLIENT_ID}:${CLIENT_SECRET}`)}`,
    );
    const params = new URLSearchParams(await refreshRequest.text());
    expect(params.get("grant_type")).toBe("refresh_token");
    expect(params.get("refresh_token")).toBe("refresh-token");
    expect(params.get("resource")).toBe(MCP_URL);
    expect(
      (await getMcpStoredOAuthCredentials(app, "U123", PROVIDER))?.tokens,
    ).toMatchObject({
      access_token: "refreshed-access-token",
      refresh_token: "rotated-refresh-token",
      issuer: AUTH_ORIGIN,
    });
  });

  async function connect() {
    const plugin = app.catalog.getDefinition(PROVIDER);
    if (!plugin) throw new Error(`Missing ${PROVIDER} fixture plugin`);
    const authProvider = await createMcpOAuthClientProvider(app, {
      provider: PROVIDER,
      threadId: "conversation-1",
      sessionId: "turn-1",
      userId: "U123",
      userMessage: "read my doc",
    });
    return {
      authProvider,
      client: new PluginMcpClient(app, plugin, { authProvider }),
    };
  }

  async function signIn(beforeCodeExchange?: () => Promise<void>) {
    const { authProvider, client } = await connect();
    try {
      await expect(client.listTools()).rejects.toBeInstanceOf(
        McpAuthorizationRequiredError,
      );
    } finally {
      await client.close();
    }
    await beforeCodeExchange?.();
    await finalizeMcpAuthorization(
      app,
      PROVIDER,
      authProvider.authSessionId,
      AUTHORIZATION_CODE,
    );
  }

  async function refresh(server: ReturnType<typeof useOAuthClientMcpServer>) {
    server.expireAccessToken();
    const { client } = await connect();
    try {
      await client.listTools();
    } finally {
      await client.close();
    }
    expect(server.tokenRequests).toHaveLength(2);
  }

  async function storedTokens() {
    return (await getMcpStoredOAuthCredentials(app, "U123", PROVIDER))?.tokens;
  }

  it("keeps the stored scope when a token refresh names none", async () => {
    const server = useOAuthClientMcpServer({ code: "docs.readonly" });

    await signIn();
    await refresh(server);

    expect(await storedTokens()).toMatchObject({
      access_token: "refreshed-access-token",
      scope: "docs.readonly",
    });
  });

  it("stores the scope a token refresh names", async () => {
    const server = useOAuthClientMcpServer({
      code: "docs docs.readonly",
      refresh: "docs.readonly",
    });

    await signIn();
    await refresh(server);

    expect(await storedTokens()).toMatchObject({
      access_token: "refreshed-access-token",
      scope: "docs.readonly",
    });
  });

  it("does not keep the old scope when a code exchange names none", async () => {
    useOAuthClientMcpServer();

    await signIn(async () => {
      const stored = await getMcpStoredOAuthCredentials(app, "U123", PROVIDER);
      await putMcpStoredOAuthCredentials(app, "U123", PROVIDER, {
        ...stored,
        tokens: {
          access_token: "old-access-token",
          token_type: "Bearer",
          scope: "docs.readonly",
        },
      });
    });

    const tokens = await storedTokens();
    expect(tokens).toMatchObject({ access_token: ACCESS_TOKEN });
    expect(tokens).not.toHaveProperty("scope");
  });
});
