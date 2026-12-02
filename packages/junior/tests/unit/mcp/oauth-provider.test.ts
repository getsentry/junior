import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getMcpAuthSession,
  getMcpServerSessionId,
  getMcpStoredOAuthCredentials,
  putMcpAuthSession,
  putMcpStoredOAuthCredentials,
  type McpAuthSessionState,
} from "@/chat/mcp/auth-store";
import { StateBackedMcpOAuthClientProvider } from "@/chat/mcp/oauth-provider";
import { useAppContext } from "../../fixtures/app-context";

const testApp = useAppContext();

const CALLBACK_URL = "https://junior.example.com/callback";
const SESSION_CONTEXT = {
  provider: "demo",
  userId: "U123",
  conversationId: "conversation-1",
  sessionId: "turn-1",
  userMessage: "/demo",
};
const STORED_SESSION: McpAuthSessionState = {
  schemaVersion: 2,
  authSessionId: "auth-session-1",
  ...SESSION_CONTEXT,
  authorizationUrl: "https://example.com/oauth/start",
  codeVerifier: "code-verifier",
  createdAtMs: 1,
  updatedAtMs: 1,
};
const STORED_CREDENTIALS = {
  clientInformation: { client_id: "client-1" },
  discoveryState: { authorizationServerUrl: "https://example.com" },
  tokens: {
    access_token: "access",
    token_type: "Bearer",
  },
};

describe("StateBackedMcpOAuthClientProvider.invalidateCredentials", () => {
  beforeEach(async () => {
    await putMcpStoredOAuthCredentials(
      testApp(),
      "U123",
      "demo",
      STORED_CREDENTIALS,
    );
  });

  it("preserves immutable attempt state when invalidating the verifier", async () => {
    await putMcpAuthSession(testApp(), STORED_SESSION);
    const provider = new StateBackedMcpOAuthClientProvider(
      testApp(),
      "auth-session-1",
      CALLBACK_URL,
    );

    await provider.invalidateCredentials("verifier");

    expect(
      await getMcpStoredOAuthCredentials(testApp(), "U123", "demo"),
    ).toEqual(STORED_CREDENTIALS);
    expect(await getMcpAuthSession(testApp(), "auth-session-1")).toEqual(
      STORED_SESSION,
    );
  });

  it("preserves immutable attempt state when invalidating credentials", async () => {
    await putMcpAuthSession(testApp(), STORED_SESSION);
    const provider = new StateBackedMcpOAuthClientProvider(
      testApp(),
      "auth-session-1",
      CALLBACK_URL,
    );

    await provider.invalidateCredentials("all");

    expect(
      await getMcpStoredOAuthCredentials(testApp(), "U123", "demo"),
    ).toEqual({});
    expect(await getMcpAuthSession(testApp(), "auth-session-1")).toEqual(
      STORED_SESSION,
    );
  });

  it("reads stored credentials without requiring a persisted auth session", async () => {
    const provider = new StateBackedMcpOAuthClientProvider(
      testApp(),
      "auth-session-1",
      CALLBACK_URL,
      SESSION_CONTEXT,
    );

    await expect(provider.tokens()).resolves.toEqual({
      access_token: "access",
      token_type: "Bearer",
    });
    expect(
      await getMcpAuthSession(testApp(), "auth-session-1"),
    ).toBeUndefined();
  });

  it("creates the auth session lazily when redirecting to authorization", async () => {
    const provider = new StateBackedMcpOAuthClientProvider(
      testApp(),
      "auth-session-1",
      CALLBACK_URL,
      { ...SESSION_CONTEXT, channelId: "C123" },
    );

    await provider.redirectToAuthorization(
      new URL("https://example.com/oauth/start"),
    );

    expect(await getMcpAuthSession(testApp(), "auth-session-1")).toMatchObject({
      authSessionId: "auth-session-1",
      ...SESSION_CONTEXT,
      channelId: "C123",
      authorizationUrl: "https://example.com/oauth/start",
    });
  });

  it("rejects replacing the verifier for an initialized attempt", async () => {
    const { authorizationUrl: _url, ...session } = STORED_SESSION;
    await putMcpAuthSession(testApp(), {
      ...session,
      codeVerifier: "original-verifier",
    });
    const provider = new StateBackedMcpOAuthClientProvider(
      testApp(),
      "auth-session-1",
      CALLBACK_URL,
    );

    await expect(
      provider.saveCodeVerifier("replacement-verifier"),
    ).rejects.toThrow("MCP OAuth authorization attempt is already initialized");
    expect(
      (await getMcpAuthSession(testApp(), "auth-session-1"))?.codeVerifier,
    ).toBe("original-verifier");
  });

  it("guards shared credential mutations before writing", async () => {
    await putMcpAuthSession(testApp(), STORED_SESSION);
    const runCredentialMutation = vi
      .fn()
      .mockRejectedValue(new Error("expired"));
    const provider = new StateBackedMcpOAuthClientProvider(
      testApp(),
      "auth-session-1",
      CALLBACK_URL,
      undefined,
      runCredentialMutation,
    );

    await expect(
      provider.saveDiscoveryState({ authorizationServerUrl: "https://auth" }),
    ).rejects.toThrow("expired");
    expect(runCredentialMutation).toHaveBeenCalledTimes(1);
    expect(
      await getMcpStoredOAuthCredentials(testApp(), "U123", "demo"),
    ).toEqual(STORED_CREDENTIALS);
  });

  it("stores the opaque MCP server session outside agent-visible state", async () => {
    const provider = new StateBackedMcpOAuthClientProvider(
      testApp(),
      "auth-session-1",
      CALLBACK_URL,
      SESSION_CONTEXT,
    );

    await provider.saveMcpServerSessionId("mcp-session-123");

    await expect(provider.getMcpServerSessionId()).resolves.toBe(
      "mcp-session-123",
    );
    expect(await getMcpServerSessionId(testApp(), "U123", "demo")).toBe(
      "mcp-session-123",
    );
    expect(
      await getMcpStoredOAuthCredentials(testApp(), "U123", "demo"),
    ).toEqual(STORED_CREDENTIALS);
  });
});
