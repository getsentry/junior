import { http, HttpResponse } from "msw";
import { describe, expect, it } from "vitest";
import { useAppContext } from "../../fixtures/app-context";
import { mswServer } from "../../msw/server";

const testApp = useAppContext({
  env: { JUNIOR_BASE_URL: "https://junior.example.com" },
  pluginConfig: {
    inlineManifests: [
      {
        manifest: {
          name: "demo",
          displayName: "Demo",
          description: "Demo plugin",
          configKeys: [],
          mcp: { transport: "http", url: "https://mcp.example.com" },
        },
      },
    ],
  },
});

const SLACK_DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} as const;

describe("createMcpOAuthClientProvider", () => {
  it("creates isolated lazy authorization attempts for the same turn", async () => {
    const { getMcpAuthSession } = await import("@/chat/mcp/auth-store");
    const { createMcpOAuthClientProvider } = await import("@/chat/mcp/oauth");

    const firstProvider = await createMcpOAuthClientProvider(testApp(), {
      provider: "demo",
      conversationId: "conversation-1",
      destination: SLACK_DESTINATION,
      sessionId: "turn-1",
      userId: "U123",
      userMessage: "use /demo",
      channelId: "C123",
      threadTs: "1712345.0001",
      configuration: { region: "us" },
    });

    const secondProvider = await createMcpOAuthClientProvider(testApp(), {
      provider: "demo",
      conversationId: "conversation-1",
      destination: SLACK_DESTINATION,
      sessionId: "turn-1",
      userId: "U123",
      userMessage: "use /demo",
      channelId: "C123",
      threadTs: "1712345.0001",
      toolChannelId: "C999",
      configuration: { region: "eu" },
    });

    expect(secondProvider.authSessionId).not.toBe(firstProvider.authSessionId);
    await expect(
      getMcpAuthSession(testApp(), firstProvider.authSessionId),
    ).resolves.toBeUndefined();
    await expect(
      getMcpAuthSession(testApp(), secondProvider.authSessionId),
    ).resolves.toBeUndefined();

    await firstProvider.saveCodeVerifier("code-verifier");
    await firstProvider.redirectToAuthorization(
      new URL("https://auth.example.com/start"),
    );

    await expect(
      getMcpAuthSession(testApp(), firstProvider.authSessionId),
    ).resolves.toMatchObject({
      schemaVersion: 2,
      authSessionId: firstProvider.authSessionId,
      provider: "demo",
      userId: "U123",
      conversationId: "conversation-1",
      destination: SLACK_DESTINATION,
      sessionId: "turn-1",
      userMessage: "use /demo",
      channelId: "C123",
      threadTs: "1712345.0001",
      configuration: { region: "us" },
      authorizationUrl: "https://auth.example.com/start",
      codeVerifier: "code-verifier",
    });
    await expect(
      getMcpAuthSession(testApp(), secondProvider.authSessionId),
    ).resolves.toBeUndefined();
  });

  it("sanitizes provider errors from the callback exchange", async () => {
    const secrets = [
      "https://auth.example.com/authorize?code=authorization-code",
      "access-token-value",
      "client-secret-value",
      "<script>alert('provider')</script>",
    ];
    // The token exchange fails with the secrets in its body. Bounding the
    // body is tested with fetchWithBoundedOAuthErrorBodies.
    mswServer.use(
      http.get(
        "https://mcp.example.com/.well-known/oauth-protected-resource",
        () =>
          HttpResponse.json({
            resource: "https://mcp.example.com/",
            authorization_servers: ["https://mcp.example.com"],
          }),
      ),
      http.get(
        "https://mcp.example.com/.well-known/oauth-authorization-server",
        () =>
          HttpResponse.json({
            issuer: "https://mcp.example.com",
            authorization_endpoint: "https://mcp.example.com/authorize",
            token_endpoint: "https://mcp.example.com/token",
            response_types_supported: ["code"],
            code_challenge_methods_supported: ["S256"],
          }),
      ),
      http.post(
        "https://mcp.example.com/token",
        () => new HttpResponse(secrets.join(" "), { status: 502 }),
      ),
    );

    const { createMcpOAuthClientProvider, finalizeMcpAuthorization } =
      await import("@/chat/mcp/oauth");
    const { McpProviderError } = await import("@/chat/mcp/errors");
    const authProvider = await createMcpOAuthClientProvider(testApp(), {
      provider: "demo",
      conversationId: "conversation-1",
      sessionId: "turn-1",
      userId: "U123",
      userMessage: "use /demo",
    });
    await authProvider.saveCodeVerifier("code-verifier");
    await authProvider.saveClientInformation({ client_id: "demo-client" });

    const error = await finalizeMcpAuthorization(
      testApp(),
      "demo",
      authProvider.authSessionId,
      "authorization-code",
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(McpProviderError);
    expect(error).toMatchObject({
      phase: "oauth_callback",
      provider: "demo",
      resourceHost: "mcp.example.com",
      status: 502,
    });
    expect((error as Error & { cause?: unknown }).cause).toBeUndefined();
    for (const secret of secrets) {
      expect((error as Error).message).not.toContain(secret);
      expect(JSON.stringify(error)).not.toContain(secret);
    }
  });
});
