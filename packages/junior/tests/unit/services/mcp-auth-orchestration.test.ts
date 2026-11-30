import { getAppContext } from "@/app/context";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSlackSource } from "@sentry/junior-plugin-api";
import { createMcpAuthOrchestration } from "@/chat/services/mcp-auth-orchestration";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
import type { PluginDefinition } from "@/chat/plugins/types";
import { useAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

useAppContext();

const {
  createMcpOAuthClientProvider,
  deleteMcpAuthSession,
  deliverPrivateMessage,
  formatProviderLabel,
  getMcpAuthSession,
  patchMcpAuthSession,
  abandonTurnRecord,
} = vi.hoisted(() => ({
  createMcpOAuthClientProvider: vi.fn(),
  deleteMcpAuthSession: vi.fn(),
  deliverPrivateMessage: vi.fn(),
  formatProviderLabel: vi.fn((_app: unknown, provider: string) => provider),
  getMcpAuthSession: vi.fn(),
  patchMcpAuthSession: vi.fn(),
  abandonTurnRecord: vi.fn(),
}));

vi.mock("@/chat/mcp/oauth", () => ({
  createMcpOAuthClientProvider,
}));

vi.mock("@/chat/mcp/auth-store", () => ({
  deleteMcpAuthSession,
  getMcpAuthSession,
  patchMcpAuthSession,
}));

vi.mock("@/chat/oauth-flow", () => ({
  deliverOAuthAuthorization: async (
    _app: unknown,
    _request: unknown,
    input: { channelId?: string; threadTs?: string; userId: string },
  ) => await deliverPrivateMessage(input),
  deliverPrivateMessage,
  formatProviderLabel,
}));

vi.mock("@/chat/task-execution/turn-cursor", () => ({
  abandonTurnRecord,
}));

function plugin(name: string): PluginDefinition {
  return {
    dir: `/plugins/${name}`,
    manifest: {
      name,
      displayName: name,
      description: `${name} plugin`,
      configKeys: [],
    },
  };
}

function botAuthPlugin(name = "bot-mcp"): PluginDefinition {
  return {
    dir: `/plugins/${name}`,
    manifest: {
      name,
      displayName: name,
      description: `${name} plugin`,
      configKeys: [],
      mcp: {
        transport: "http",
        url: "https://mcp.example.com",
        auth: {
          issuer: "https://junior.example.com",
          keyId: "junior-1",
          privateKeyEnv: "BOT_MCP_PRIVATE_KEY",
        },
      },
    },
  };
}

const slackSource = createSlackSource({
  teamId: "T123",
  channelId: "C123",
  messageTs: "1700000000.source",
  threadTs: "1700000000.000000",
  visibility: "private",
});

describe("createMcpAuthOrchestration", () => {
  beforeEach(() => {
    createMcpOAuthClientProvider.mockReset();
    createMcpOAuthClientProvider.mockResolvedValue({
      authSessionId: "auth_1",
    });
    deleteMcpAuthSession.mockReset();
    deliverPrivateMessage.mockReset();
    formatProviderLabel.mockClear();
    getMcpAuthSession.mockReset();
    patchMcpAuthSession.mockReset();
    abandonTurnRecord.mockReset();
  });

  it("returns a deterministic error instead of delivering auth links when authorization is disabled", async () => {
    const abortAgent = vi.fn();
    const orchestration = createMcpAuthOrchestration(getAppContext(), {
      abortAgent,
      conversationId: "slack:C123:1700000000.000000",
      sessionId: "scheduled:sched_1:1000",
      actorId: "U123",
      channelId: "C123",
      source: slackSource,
      threadTs: "1700000000.000000",
      userMessage: "<scheduled-automation-run />",
      getConfiguration: () => ({}),
      interactiveAuthEnabled: false,
    });

    await orchestration.authProviderFactory(plugin("github"));

    await expect(
      orchestration.onAuthorizationRequired("github"),
    ).rejects.toBeInstanceOf(AuthorizationFlowDisabledError);

    expect(deleteMcpAuthSession).toHaveBeenCalledWith(
      expect.anything(),
      "auth_1",
    );
    expect(createMcpOAuthClientProvider).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({
        source: slackSource,
      }),
    );
    expect(patchMcpAuthSession).not.toHaveBeenCalled();
    expect(getMcpAuthSession).not.toHaveBeenCalled();
    expect(deliverPrivateMessage).not.toHaveBeenCalled();
    expect(abortAgent).not.toHaveBeenCalled();
  });

  it("does not enter the user OAuth pause path for bot-authenticated providers", async () => {
    const abortAgent = vi.fn();
    const orchestration = createMcpAuthOrchestration(getAppContext(), {
      abortAgent,
      conversationId: "slack:C123:1700000000.000000",
      sessionId: "run_bot",
      actorId: "U123",
      channelId: "C123",
      source: slackSource,
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      getConfiguration: () => ({}),
      recordPendingAuth: vi.fn(),
    });

    await expect(
      orchestration.authProviderFactory(botAuthPlugin()),
    ).resolves.toBeDefined();

    await expect(
      orchestration.onAuthorizationRequired("bot-mcp"),
    ).resolves.toBe(false);

    expect(createMcpOAuthClientProvider).not.toHaveBeenCalled();
    expect(deleteMcpAuthSession).not.toHaveBeenCalled();
    expect(patchMcpAuthSession).not.toHaveBeenCalled();
    expect(getMcpAuthSession).not.toHaveBeenCalled();
    expect(deliverPrivateMessage).not.toHaveBeenCalled();
    expect(abortAgent).not.toHaveBeenCalled();
    expect(orchestration.getPendingPause()).toBeUndefined();
  });

  it("fails before preparing and delivering an auth link when pending auth cannot be recorded", async () => {
    const abortAgent = vi.fn();
    const orchestration = createMcpAuthOrchestration(getAppContext(), {
      abortAgent,
      conversationId: "slack:C123:1700000000.000000",
      sessionId: "run_new",
      actorId: "U123",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      getConfiguration: () => ({}),
    });

    await expect(
      orchestration.authProviderFactory(plugin("github")),
    ).rejects.toThrow(
      'Missing pending auth recorder for MCP authorization pause "github"',
    );

    expect(createMcpOAuthClientProvider).not.toHaveBeenCalled();
    expect(patchMcpAuthSession).not.toHaveBeenCalled();
    expect(getMcpAuthSession).not.toHaveBeenCalled();
    expect(deliverPrivateMessage).not.toHaveBeenCalled();
    expect(abortAgent).not.toHaveBeenCalled();
  });

  it("sends a fresh link when the pending auth belongs to a previous session", async () => {
    const abortAgent = vi.fn();
    const recordPendingAuth = vi.fn();
    getMcpAuthSession.mockResolvedValue({
      authorizationUrl: "https://mcp.example/authorize",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userId: "U123",
    });
    deliverPrivateMessage.mockResolvedValue({ channelId: "D123" });

    const orchestration = createMcpAuthOrchestration(getAppContext(), {
      abortAgent,
      conversationId: "slack:C123:1700000000.000000",
      sessionId: "run_new",
      actorId: "U123",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      pendingAuth: {
        authSessionId: "github-auth-session",
        kind: "mcp",
        provider: "github",
        actorId: "U123",
        sessionId: "run_old",
        linkSentAtMs: Date.now(),
      },
      getConfiguration: () => ({}),
      recordPendingAuth,
    });

    await orchestration.authProviderFactory(plugin("github"));

    await expect(orchestration.onAuthorizationRequired("github")).resolves.toBe(
      true,
    );
    expect(orchestration.getPendingPause()).toMatchObject({
      requestText: "use MCP",
    });

    expect(deliverPrivateMessage).toHaveBeenCalledWith(
      expect.objectContaining({
        userId: "U123",
      }),
    );
    expect(patchMcpAuthSession).toHaveBeenCalledWith(
      expect.anything(),
      "auth_1",
      {
        configuration: {},
        toolChannelId: "C123",
      },
    );
    expect(getMcpAuthSession).toHaveBeenCalledWith(expect.anything(), "auth_1");
    expect(deleteMcpAuthSession).not.toHaveBeenCalled();
    expect(recordPendingAuth).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        kind: "mcp",
        provider: "github",
        actorId: "U123",
        sessionId: "run_new",
      }),
    );
    expect(recordPendingAuth).toHaveBeenCalledTimes(1);
    expect(abandonTurnRecord).toHaveBeenCalledWith(getAppContext(), {
      conversationId: "slack:C123:1700000000.000000",
      turnId: "run_old",
      errorMessage:
        "Abandoned by a newer auth-blocked request in the same conversation.",
    });
    expect(recordPendingAuth.mock.invocationCallOrder[0]).toBeLessThan(
      deliverPrivateMessage.mock.invocationCallOrder[0]!,
    );
    expect(patchMcpAuthSession.mock.invocationCallOrder[0]).toBeLessThan(
      getMcpAuthSession.mock.invocationCallOrder[0]!,
    );
    expect(getMcpAuthSession.mock.invocationCallOrder[0]).toBeLessThan(
      recordPendingAuth.mock.invocationCallOrder[0]!,
    );
    expect(deliverPrivateMessage.mock.invocationCallOrder[0]).toBeLessThan(
      abandonTurnRecord.mock.invocationCallOrder[0]!,
    );
    expect(abortAgent).toHaveBeenCalledTimes(1);
  });

  it("updates the surviving attempt when reusing a pending link", async () => {
    const abortAgent = vi.fn();
    const recordPendingAuth = vi.fn();
    const pendingAuth = {
      authSessionId: "auth_existing",
      kind: "mcp" as const,
      provider: "github",
      actorId: "U123",
      sessionId: "run_1",
      linkSentAtMs: Date.now(),
    };
    getMcpAuthSession.mockResolvedValue({ authSessionId: "auth_existing" });

    const orchestration = createMcpAuthOrchestration(getAppContext(), {
      abortAgent,
      conversationId: "slack:C123:1700000000.000000",
      sessionId: "run_1",
      actorId: "U123",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      pendingAuth,
      getConfiguration: () => ({ region: "us" }),
      recordPendingAuth,
    });

    await orchestration.authProviderFactory(plugin("github"));

    await expect(orchestration.onAuthorizationRequired("github")).resolves.toBe(
      true,
    );

    expect(patchMcpAuthSession).toHaveBeenCalledWith(
      expect.anything(),
      "auth_existing",
      {
        configuration: { region: "us" },
        toolChannelId: "C123",
      },
    );
    expect(deleteMcpAuthSession).toHaveBeenCalledWith(
      expect.anything(),
      "auth_1",
    );
    expect(deliverPrivateMessage).not.toHaveBeenCalled();
    expect(recordPendingAuth).toHaveBeenCalledWith(pendingAuth);
    expect(abandonTurnRecord).not.toHaveBeenCalled();
    expect(abortAgent).toHaveBeenCalledTimes(1);
  });

  it("restores the prior pending attempt when private link delivery fails", async () => {
    const abortAgent = vi.fn();
    const recordPendingAuth = vi.fn();
    const previousPendingAuth = {
      authSessionId: "auth_old",
      kind: "mcp" as const,
      provider: "github",
      actorId: "U123",
      sessionId: "run_old",
      linkSentAtMs: 1,
    };
    getMcpAuthSession.mockResolvedValue({
      authorizationUrl: "https://mcp.example/authorize",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userId: "U123",
    });
    deliverPrivateMessage.mockResolvedValue(false);

    const orchestration = createMcpAuthOrchestration(getAppContext(), {
      abortAgent,
      conversationId: "slack:C123:1700000000.000000",
      sessionId: "run_new",
      actorId: "U123",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      pendingAuth: previousPendingAuth,
      getConfiguration: () => ({}),
      recordPendingAuth,
    });

    await orchestration.authProviderFactory(plugin("github"));

    await expect(
      orchestration.onAuthorizationRequired("github"),
    ).rejects.toThrow(
      'Unable to deliver MCP authorization link for plugin "github"',
    );

    expect(recordPendingAuth).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ authSessionId: "auth_1" }),
    );
    expect(deleteMcpAuthSession).toHaveBeenCalledWith(
      expect.anything(),
      "auth_1",
    );
    expect(recordPendingAuth).toHaveBeenNthCalledWith(2, previousPendingAuth);
    expect(abandonTurnRecord).not.toHaveBeenCalled();
    expect(abortAgent).not.toHaveBeenCalled();
  });
});
