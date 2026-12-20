import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import type { OAuthClientInformationMixed } from "@modelcontextprotocol/sdk/shared/auth.js";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  SERVICE_ACCOUNT_MCP_CODE,
  SERVICE_ACCOUNT_MCP_URL,
  useServiceAccountMcpServer,
} from "../../fixtures/service-account-mcp";
import { McpAuthorizationRequiredError } from "@/chat/mcp/client";
import {
  McpServiceAccountRequiredError,
  McpToolError,
} from "@/chat/mcp/errors";
import {
  deleteMcpStoredOAuthCredentials,
  putMcpStoredOAuthCredentials,
} from "@/chat/mcp/auth-store";
import {
  createMcpServiceAccountClientProvider,
  deleteMcpServiceAccountCredentials,
  finishMcpServiceAccountSignIn,
  getMcpServiceAccountCredentials,
  startMcpServiceAccountSignIn,
} from "@/chat/mcp/service-account";
import { McpToolManager } from "@/chat/mcp/tool-manager";
import type { PluginDefinition } from "@/chat/plugins/types";
import { createMcpAuthOrchestration } from "@/chat/services/mcp-auth-orchestration";
import { useAppContext } from "../../fixtures/app-context";
import { useLogRecords } from "../../fixtures/logging";

const testApp = useAppContext();

const PROVIDER = "docs-mcp";
const ACTOR_ID = "U123";

const plugin: PluginDefinition = {
  dir: `/plugins/${PROVIDER}`,
  manifest: {
    name: PROVIDER,
    displayName: "Docs MCP",
    description: "Docs MCP server",
    configKeys: [],
    mcp: {
      transport: "http",
      url: SERVICE_ACCOUNT_MCP_URL,
      allowedTools: ["search", "create"],
    },
    accounts: { serviceAccount: { tools: ["search"] } },
  },
};

const onlyPlugin: PluginDefinition = {
  ...plugin,
  manifest: {
    ...plugin.manifest,
    accounts: { userOAuth: false, serviceAccount: { tools: ["search"] } },
  },
};

async function connectServiceAccount(): Promise<void> {
  const { authorizationUrl } = await startMcpServiceAccountSignIn(testApp(), {
    plugin,
    redirectUrl: "http://127.0.0.1:8765/oauth/callback",
  });
  const result = await finishMcpServiceAccountSignIn(testApp(), {
    callback: new URLSearchParams({
      code: SERVICE_ACCOUNT_MCP_CODE,
      state: authorizationUrl.searchParams.get("state") ?? "",
    }),
    plugin,
  });
  expect(result.ok).toBe(true);
}

function unconnectedActorAuth(): OAuthClientProvider {
  let clientInformation: OAuthClientInformationMixed | undefined;
  return {
    redirectUrl: "https://junior.example.test/api/oauth/callback/mcp/docs-mcp",
    clientMetadata: {
      redirect_uris: [
        "https://junior.example.test/api/oauth/callback/mcp/docs-mcp",
      ],
    },
    clientInformation: () => clientInformation,
    saveClientInformation: (next) => {
      clientInformation = next;
    },
    tokens: () => undefined,
    saveTokens: () => undefined,
    redirectToAuthorization: () => undefined,
    saveCodeVerifier: () => undefined,
    codeVerifier: () => "verifier",
  };
}

function createSystemManager(
  onAuthorizationRequired = vi.fn(),
  managedPlugin = plugin,
) {
  const mcpAuth = createMcpAuthOrchestration(testApp(), {
    threadId: "conversation-service-account-system",
    getConfiguration: () => ({}),
    sessionId: "turn-service-account-system",
    userMessage: "file the weekly report",
  });
  return new McpToolManager(testApp(), [managedPlugin], {
    authProviderFactory: mcpAuth.authProviderFactory,
    serviceAccountProviderFactory: mcpAuth.serviceAccountProviderFactory,
    onAuthorizationRequired,
  });
}

function createManager(
  onAuthorizationRequired = vi.fn(),
  managedPlugin = plugin,
  authProviderFactory = unconnectedActorAuth,
) {
  const mcpAuth = createMcpAuthOrchestration(testApp(), {
    actorId: ACTOR_ID,
    threadId: "conversation-service-account",
    getConfiguration: () => ({}),
    sessionId: "turn-service-account",
    userMessage: "find the onboarding doc",
  });
  return {
    mcpAuth,
    manager: new McpToolManager(testApp(), [managedPlugin], {
      authProviderFactory,
      serviceAccountProviderFactory: mcpAuth.serviceAccountProviderFactory,
      onAuthorizationRequired,
    }),
  };
}

function tool(manager: McpToolManager, rawName: string) {
  const found = manager
    .getResolvedActiveTools({ provider: PROVIDER })
    .find((candidate) => candidate.rawName === rawName);
  if (!found) {
    throw new Error(`missing tool ${rawName}`);
  }
  return found;
}

describe("MCP service account auth", () => {
  beforeEach(async () => {
    await deleteMcpStoredOAuthCredentials(testApp(), ACTOR_ID, PROVIDER);
    await deleteMcpServiceAccountCredentials(testApp(), PROVIDER);
  });

  it("reads through the service account and sends other tools to the actor's own connection, or fails them for a system actor", async () => {
    useServiceAccountMcpServer();
    const onAuthorizationRequired = vi.fn(async () => false);

    const unconnected = createManager(onAuthorizationRequired);
    try {
      await expect(
        unconnected.mcpAuth.serviceAccountProviderFactory(plugin),
      ).resolves.toBeUndefined();
      await expect(
        unconnected.manager.activateProvider(PROVIDER),
      ).rejects.toBeInstanceOf(McpAuthorizationRequiredError);
      expect(onAuthorizationRequired).toHaveBeenCalledWith(
        PROVIDER,
        expect.any(McpAuthorizationRequiredError),
        undefined,
      );
    } finally {
      await unconnected.manager.close();
    }
    onAuthorizationRequired.mockClear();

    await connectServiceAccount();
    const { manager, mcpAuth } = createManager(onAuthorizationRequired);
    const records = useLogRecords();

    try {
      await manager.activateProvider(PROVIDER);
      await expect(tool(manager, "search").execute({})).resolves.toMatchObject({
        content: [{ type: "text", text: "access-1" }],
      });
      expect(
        records.find((record) => record.eventName === "mcp.tool_call.completed")
          ?.attributes,
      ).toMatchObject({
        "app.credential.account": "service_account",
        "app.log.audit": true,
      });

      await expect(tool(manager, "create").execute({})).rejects.toBeInstanceOf(
        McpAuthorizationRequiredError,
      );
      expect(onAuthorizationRequired).toHaveBeenCalledWith(
        PROVIDER,
        expect.any(McpAuthorizationRequiredError),
        { toolName: "create" },
      );

      await putMcpStoredOAuthCredentials(testApp(), ACTOR_ID, PROVIDER, {
        tokens: { access_token: "actor-token", token_type: "Bearer" },
      });
      await expect(
        mcpAuth.serviceAccountProviderFactory(plugin),
      ).resolves.toBeUndefined();
    } finally {
      await manager.close();
    }
    onAuthorizationRequired.mockClear();

    const system = createSystemManager(onAuthorizationRequired);
    try {
      await system.activateProvider(PROVIDER);
      await expect(tool(system, "search").execute({})).resolves.toMatchObject({
        content: [{ type: "text", text: "access-1" }],
      });
      const failure = await tool(system, "create")
        .execute({})
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(McpToolError);
      expect(failure).toMatchObject({
        message: expect.stringMatching(/^Docs MCP tool create /),
      });
    } finally {
      await system.close();
    }
    expect(onAuthorizationRequired).not.toHaveBeenCalled();
  });

  it("lets the service account call tools that the server marks read-only, without review, when the plugin trusts the marks", async () => {
    useServiceAccountMcpServer();
    await connectServiceAccount();
    const trustingPlugin: PluginDefinition = {
      ...plugin,
      manifest: {
        ...plugin.manifest,
        mcp: {
          ...plugin.manifest.mcp!,
          allowedTools: ["search", "create", "lookup", "purge"],
          trustReadOnlyHints: true,
        },
      },
    };
    const system = createSystemManager(vi.fn(), trustingPlugin);
    try {
      await system.activateProvider(PROVIDER);
      expect(tool(system, "lookup").skipReview).toBe(true);
      await expect(tool(system, "lookup").execute({})).resolves.toMatchObject({
        content: [{ type: "text", text: "access-1" }],
      });
      for (const rawName of ["create", "purge"]) {
        expect(tool(system, rawName).skipReview).toBeUndefined();
        await expect(tool(system, rawName).execute({})).rejects.toBeInstanceOf(
          McpToolError,
        );
      }
    } finally {
      await system.close();
    }
  });

  it("uses only the service account when the plugin allows no actor connections", async () => {
    useServiceAccountMcpServer();
    const onAuthorizationRequired = vi.fn(async () => false);
    const actorAuth = vi.fn(unconnectedActorAuth);
    await putMcpStoredOAuthCredentials(testApp(), ACTOR_ID, PROVIDER, {
      tokens: { access_token: "actor-token", token_type: "Bearer" },
    });

    const unconnected = createManager(
      onAuthorizationRequired,
      onlyPlugin,
      actorAuth,
    ).manager;
    try {
      await expect(
        unconnected.activateProvider(PROVIDER),
      ).rejects.toBeInstanceOf(McpServiceAccountRequiredError);
    } finally {
      await unconnected.close();
    }

    await connectServiceAccount();
    const connected = createManager(
      onAuthorizationRequired,
      onlyPlugin,
      actorAuth,
    ).manager;
    try {
      await connected.activateProvider(PROVIDER);
      expect(
        connected.getResolvedActiveTools().map((managed) => managed.rawName),
      ).toEqual(["search"]);
      await expect(
        tool(connected, "search").execute({}),
      ).resolves.toMatchObject({
        content: [{ type: "text", text: "access-1" }],
      });
    } finally {
      await connected.close();
    }
    expect(actorAuth).not.toHaveBeenCalled();
    expect(onAuthorizationRequired).not.toHaveBeenCalled();
  });

  it("refreshes the shared token and falls back to the actor once the provider revokes the grant", async () => {
    const server = useServiceAccountMcpServer();
    await connectServiceAccount();

    server.expireAccessTokens();
    server.setTokenEndpointDown(true);
    const outage = createManager().manager;
    try {
      const failure = await outage
        .activateProvider(PROVIDER)
        .catch((error: unknown) => error);
      expect(failure).toBeInstanceOf(Error);
      expect(failure).not.toBeInstanceOf(McpAuthorizationRequiredError);
    } finally {
      await outage.close();
    }
    expect(
      (await getMcpServiceAccountCredentials(testApp(), PROVIDER))?.tokens
        .refresh_token,
    ).toBe("refresh-1");
    server.setTokenEndpointDown(false);

    const stale = createMcpServiceAccountClientProvider(
      testApp(),
      PROVIDER,
      (await getMcpServiceAccountCredentials(testApp(), PROVIDER))!,
    );
    await expect(stale.tokens()).resolves.toMatchObject({
      refresh_token: "refresh-1",
    });
    const refreshed = createManager().manager;
    try {
      await refreshed.activateProvider(PROVIDER);
      await expect(
        tool(refreshed, "search").execute({}),
      ).resolves.toMatchObject({
        content: [{ type: "text", text: "access-2" }],
      });
    } finally {
      await refreshed.close();
    }
    await stale.invalidateCredentials?.("tokens");
    const staleRedirect = await Promise.resolve(
      stale.redirectToAuthorization(new URL(`${SERVICE_ACCOUNT_MCP_URL}/x`)),
    ).catch((error: unknown) => error);
    expect(staleRedirect).toBeInstanceOf(Error);
    expect(staleRedirect).not.toBeInstanceOf(McpAuthorizationRequiredError);
    expect(
      (await getMcpServiceAccountCredentials(testApp(), PROVIDER))?.tokens
        .refresh_token,
    ).toBe("refresh-2");
    await expect(stale.tokens()).resolves.toMatchObject({
      refresh_token: "refresh-2",
    });

    server.revokeGrant();
    const onAuthorizationRequired = vi.fn(async () => false);
    const revoked = createManager(onAuthorizationRequired).manager;
    try {
      await expect(revoked.activateProvider(PROVIDER)).rejects.toBeInstanceOf(
        McpAuthorizationRequiredError,
      );
    } finally {
      await revoked.close();
    }
    expect(onAuthorizationRequired).toHaveBeenCalledWith(
      PROVIDER,
      expect.any(McpAuthorizationRequiredError),
      undefined,
    );
    await expect(
      getMcpServiceAccountCredentials(testApp(), PROVIDER),
    ).resolves.toBeUndefined();
  });

  it("reports the missing account when a service-account-only grant is revoked", async () => {
    const server = useServiceAccountMcpServer();
    await connectServiceAccount();
    server.revokeGrant();
    const onAuthorizationRequired = vi.fn(async () => false);
    const { manager } = createManager(onAuthorizationRequired, onlyPlugin);
    try {
      await expect(manager.activateProvider(PROVIDER)).rejects.toBeInstanceOf(
        McpServiceAccountRequiredError,
      );
    } finally {
      await manager.close();
    }
    expect(onAuthorizationRequired).not.toHaveBeenCalled();
    await expect(
      getMcpServiceAccountCredentials(testApp(), PROVIDER),
    ).resolves.toBeUndefined();
  });
});
