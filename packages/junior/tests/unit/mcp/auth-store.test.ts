import { describe, expect, it } from "vitest";
import { loadConfig } from "@/config";
import { useAppContext } from "../../fixtures/app-context";

const SLACK_DESTINATION = {
  platform: "slack",
  teamId: "T123",
  channelId: "C123",
} as const;

function buildSession(
  authSessionId: string,
  overrides: Partial<{
    provider: string;
    userId: string;
    conversationId: string;
    destination: typeof SLACK_DESTINATION;
    sessionId: string;
    userMessage: string;
  }> = {},
) {
  return {
    schemaVersion: 2 as const,
    authSessionId,
    provider: overrides.provider ?? "notion",
    userId: overrides.userId ?? "U123",
    conversationId: overrides.conversationId ?? "conversation-1",
    destination: overrides.destination ?? SLACK_DESTINATION,
    sessionId: overrides.sessionId ?? `turn-${authSessionId}`,
    userMessage: overrides.userMessage ?? "test notion skill",
    createdAtMs: 1,
    updatedAtMs: 1,
  };
}

describe("MCP auth session store", () => {
  const testApp = useAppContext({
    config: loadConfig({
      env: process.env,
      options: { state: { adapter: "memory" } },
    }),
  });

  it("deletes every pending auth session for one user/provider pair", async () => {
    const {
      deleteMcpAuthSessionsForUserProvider,
      getMcpAuthSession,
      putMcpAuthSession,
    } = await import("@/chat/mcp/auth-store");

    await putMcpAuthSession(testApp(), buildSession("auth-1"));
    await putMcpAuthSession(testApp(), buildSession("auth-2"));
    await putMcpAuthSession(
      testApp(),
      buildSession("auth-3", { provider: "github" }),
    );
    await putMcpAuthSession(
      testApp(),
      buildSession("auth-4", { userId: "U999" }),
    );

    await deleteMcpAuthSessionsForUserProvider(testApp(), "U123", "notion");

    await expect(
      getMcpAuthSession(testApp(), "auth-1"),
    ).resolves.toBeUndefined();
    await expect(
      getMcpAuthSession(testApp(), "auth-2"),
    ).resolves.toBeUndefined();
    await expect(getMcpAuthSession(testApp(), "auth-3")).resolves.toEqual(
      expect.objectContaining({ authSessionId: "auth-3" }),
    );
    await expect(getMcpAuthSession(testApp(), "auth-4")).resolves.toEqual(
      expect.objectContaining({ authSessionId: "auth-4" }),
    );
  });

  it("ignores legacy attempt payloads stored under the v2 key", async () => {
    const { getMcpAuthSession } = await import("@/chat/mcp/auth-store");
    const state = testApp().state;
    await state.connect();
    const { encryptSecret } = await import("@/chat/encryption/secret");
    const key = "junior:mcp_oauth_attempt:v2:legacy-auth";
    await state.set(
      key,
      encryptSecret(
        testApp(),
        JSON.stringify({ ...buildSession("legacy-auth"), schemaVersion: 1 }),
        key,
      ),
    );

    await expect(
      getMcpAuthSession(testApp(), "legacy-auth"),
    ).resolves.toBeUndefined();
  });

  it("reads attempts saved before encryption", async () => {
    const { getMcpAuthSession } = await import("@/chat/mcp/auth-store");
    const state = testApp().state;
    await state.connect();
    await state.set(
      "junior:mcp_oauth_attempt:v2:plaintext-auth",
      JSON.stringify(buildSession("plaintext-auth")),
    );

    await expect(
      getMcpAuthSession(testApp(), "plaintext-auth"),
    ).resolves.toEqual(
      expect.objectContaining({ authSessionId: "plaintext-auth" }),
    );
  });

  it("keeps the code verifier encrypted at rest", async () => {
    const { getMcpAuthSession, putMcpAuthSession } =
      await import("@/chat/mcp/auth-store");

    await putMcpAuthSession(testApp(), {
      ...buildSession("auth-pkce"),
      codeVerifier: "pkce-verifier",
    });

    const stored = await testApp().state.get<string>(
      "junior:mcp_oauth_attempt:v2:auth-pkce",
    );
    expect(stored).toMatch(/^jenc:v1:/);
    expect(stored).not.toContain("pkce-verifier");
    await expect(getMcpAuthSession(testApp(), "auth-pkce")).resolves.toEqual(
      expect.objectContaining({ codeVerifier: "pkce-verifier" }),
    );
  });

  it("keeps bulk deletion working after one sibling session is removed directly", async () => {
    const {
      deleteMcpAuthSession,
      deleteMcpAuthSessionsForUserProvider,
      getMcpAuthSession,
      putMcpAuthSession,
    } = await import("@/chat/mcp/auth-store");

    await putMcpAuthSession(testApp(), buildSession("auth-1"));
    await putMcpAuthSession(testApp(), buildSession("auth-2"));
    await putMcpAuthSession(
      testApp(),
      buildSession("auth-3", { provider: "github" }),
    );

    await deleteMcpAuthSession(testApp(), "auth-1");
    await deleteMcpAuthSessionsForUserProvider(testApp(), "U123", "notion");

    await expect(
      getMcpAuthSession(testApp(), "auth-1"),
    ).resolves.toBeUndefined();
    await expect(
      getMcpAuthSession(testApp(), "auth-2"),
    ).resolves.toBeUndefined();
    await expect(getMcpAuthSession(testApp(), "auth-3")).resolves.toEqual(
      expect.objectContaining({ authSessionId: "auth-3" }),
    );
  });

  it("stores and clears the opaque MCP server session per user/provider", async () => {
    const {
      deleteMcpServerSessionId,
      getMcpServerSessionId,
      putMcpServerSessionId,
    } = await import("@/chat/mcp/auth-store");

    await putMcpServerSessionId(testApp(), "U123", "notion", "mcp-session-1");

    await expect(
      getMcpServerSessionId(testApp(), "U123", "notion"),
    ).resolves.toBe("mcp-session-1");
    await expect(
      getMcpServerSessionId(testApp(), "U123", "github"),
    ).resolves.toBe(undefined);

    await deleteMcpServerSessionId(testApp(), "U123", "notion");

    await expect(
      getMcpServerSessionId(testApp(), "U123", "notion"),
    ).resolves.toBe(undefined);
  });
});
