import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  createLocalSource,
  createSlackSource,
} from "@sentry/junior-plugin-api";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { getMcpAuthSession, putMcpAuthSession } from "@/chat/mcp/auth-store";
import { StateBackedMcpOAuthClientProvider } from "@/chat/mcp/oauth-provider";
import { createMcpAuthOrchestration } from "@/chat/services/mcp-auth-orchestration";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
import type { PluginDefinition } from "@/chat/plugins/types";
import type { ConversationPendingAuthState } from "@/chat/state/conversation";
import {
  getTurnRecord,
  upsertTurnRecord,
} from "@/chat/task-execution/turn-cursor";
import { useAppContext } from "../../fixtures/app-context";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { useDatabase } from "../../fixtures/sql";
import { queueSlackApiError } from "../../msw/handlers/slack-api";

useDatabase();

const PROVIDER = "eval-auth";
const AUTHORIZATION_URL = "https://eval-auth.example.test/authorize?state=1";
const CONVERSATION_ID = "local:cli:conversation-1";

const testApp = useAppContext({
  paths: {
    pluginRoots: [
      path.resolve(import.meta.dirname, "../../fixtures/plugins/eval-auth"),
    ],
  },
  env: { JUNIOR_BASE_URL: "https://junior.example.com" },
});

function plugin(): PluginDefinition {
  const definition = testApp().catalog.getDefinition(PROVIDER);
  if (!definition) throw new Error(`Missing ${PROVIDER} fixture plugin`);
  return definition;
}

/** Store the authorization URL, as the MCP SDK does before it reports 401. */
async function redirect(
  provider: OAuthClientProvider | undefined,
): Promise<StateBackedMcpOAuthClientProvider> {
  if (!(provider instanceof StateBackedMcpOAuthClientProvider)) {
    throw new Error("Expected a user OAuth provider");
  }
  await provider.redirectToAuthorization(new URL(AUTHORIZATION_URL));
  return provider;
}

async function seedAuthPausedTurn(turnId: string): Promise<void> {
  await upsertTurnRecord(testApp(), {
    conversationId: CONVERSATION_ID,
    turnId,
    sliceId: 1,
    source: createLocalSource(CONVERSATION_ID),
    state: "paused",
    resumeReason: "auth",
    piMessages: [],
  });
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
  it("returns a deterministic error instead of delivering auth links when authorization is disabled", async () => {
    const abortAgent = vi.fn();
    const orchestration = createMcpAuthOrchestration(testApp(), {
      abortAgent,
      conversationId: CONVERSATION_ID,
      sessionId: "scheduled:sched_1:1000",
      actorId: "U123",
      channelId: "C123",
      source: slackSource,
      threadTs: "1700000000.000000",
      userMessage: "<scheduled-automation-run />",
      getConfiguration: () => ({}),
      interactiveAuthEnabled: false,
    });

    const provider = await redirect(
      await orchestration.authProviderFactory(plugin()),
    );
    expect(
      await getMcpAuthSession(testApp(), provider.authSessionId),
    ).toMatchObject({ source: slackSource });

    await expect(
      orchestration.onAuthorizationRequired(PROVIDER),
    ).rejects.toBeInstanceOf(AuthorizationFlowDisabledError);

    expect(
      await getMcpAuthSession(testApp(), provider.authSessionId),
    ).toBeUndefined();
    expect(slackApiOutbox.calls()).toEqual([]);
    expect(abortAgent).not.toHaveBeenCalled();
  });

  it("does not enter the user OAuth pause path for bot-authenticated providers", async () => {
    const abortAgent = vi.fn();
    const orchestration = createMcpAuthOrchestration(testApp(), {
      abortAgent,
      conversationId: CONVERSATION_ID,
      sessionId: "run_bot",
      actorId: "U123",
      channelId: "C123",
      source: slackSource,
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      getConfiguration: () => ({}),
      recordPendingAuth: vi.fn(),
    });

    const provider = await orchestration.authProviderFactory(botAuthPlugin());
    expect(provider).toBeDefined();
    expect(provider).not.toBeInstanceOf(StateBackedMcpOAuthClientProvider);

    await expect(
      orchestration.onAuthorizationRequired("bot-mcp"),
    ).resolves.toBe(false);

    expect(slackApiOutbox.calls()).toEqual([]);
    expect(abortAgent).not.toHaveBeenCalled();
    expect(orchestration.getPendingPause()).toBeUndefined();
  });

  it("fails before preparing and delivering an auth link when pending auth cannot be recorded", async () => {
    const abortAgent = vi.fn();
    const orchestration = createMcpAuthOrchestration(testApp(), {
      abortAgent,
      conversationId: CONVERSATION_ID,
      sessionId: "run_new",
      actorId: "U123",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      getConfiguration: () => ({}),
    });

    await expect(orchestration.authProviderFactory(plugin())).rejects.toThrow(
      `Missing pending auth recorder for MCP authorization pause "${PROVIDER}"`,
    );

    expect(slackApiOutbox.calls()).toEqual([]);
    expect(abortAgent).not.toHaveBeenCalled();
  });

  it("sends a fresh link when the pending auth belongs to a previous session", async () => {
    await seedAuthPausedTurn("run_old");
    const abortAgent = vi.fn();
    // Links that Slack had when each pending auth was recorded.
    const linksWhenRecorded: string[][] = [];
    const recordPendingAuth = vi.fn(() => {
      linksWhenRecorded.push(slackApiOutbox.authorizationLinks("U123"));
    });

    const orchestration = createMcpAuthOrchestration(testApp(), {
      abortAgent,
      conversationId: CONVERSATION_ID,
      sessionId: "run_new",
      actorId: "U123",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      pendingAuth: {
        authSessionId: "github-auth-session",
        kind: "mcp",
        provider: PROVIDER,
        actorId: "U123",
        sessionId: "run_old",
        linkSentAtMs: Date.now(),
      },
      getConfiguration: () => ({}),
      recordPendingAuth,
    });

    const provider = await redirect(
      await orchestration.authProviderFactory(plugin()),
    );

    await expect(orchestration.onAuthorizationRequired(PROVIDER)).resolves.toBe(
      true,
    );
    expect(orchestration.getPendingPause()).toMatchObject({
      requestText: "use MCP",
    });

    expect(slackApiOutbox.authorizationLinks("U123")).toEqual([
      AUTHORIZATION_URL,
    ]);
    expect(
      await getMcpAuthSession(testApp(), provider.authSessionId),
    ).toMatchObject({ configuration: {}, toolChannelId: "C123" });
    expect(recordPendingAuth).toHaveBeenCalledTimes(1);
    expect(recordPendingAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        authSessionId: provider.authSessionId,
        kind: "mcp",
        provider: PROVIDER,
        actorId: "U123",
        sessionId: "run_new",
      }),
    );
    expect(linksWhenRecorded).toEqual([[]]);
    expect(
      await getTurnRecord(testApp(), CONVERSATION_ID, "run_old"),
    ).toMatchObject({
      state: "abandoned",
      errorMessage:
        "Abandoned by a newer auth-blocked request in the same conversation.",
    });
    expect(abortAgent).toHaveBeenCalledTimes(1);
  });

  it("updates the surviving attempt when reusing a pending link", async () => {
    const abortAgent = vi.fn();
    const recordPendingAuth = vi.fn();
    const pendingAuth = {
      authSessionId: "auth_existing",
      kind: "mcp" as const,
      provider: PROVIDER,
      actorId: "U123",
      sessionId: "run_1",
      linkSentAtMs: Date.now(),
    };
    await putMcpAuthSession(testApp(), {
      schemaVersion: 2,
      authSessionId: "auth_existing",
      provider: PROVIDER,
      userId: "U123",
      conversationId: CONVERSATION_ID,
      sessionId: "run_1",
      userMessage: "use MCP",
      authorizationUrl: AUTHORIZATION_URL,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    });

    const orchestration = createMcpAuthOrchestration(testApp(), {
      abortAgent,
      conversationId: CONVERSATION_ID,
      sessionId: "run_1",
      actorId: "U123",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      pendingAuth,
      getConfiguration: () => ({ region: "us" }),
      recordPendingAuth,
    });

    const provider = await redirect(
      await orchestration.authProviderFactory(plugin()),
    );

    await expect(orchestration.onAuthorizationRequired(PROVIDER)).resolves.toBe(
      true,
    );

    expect(await getMcpAuthSession(testApp(), "auth_existing")).toMatchObject({
      configuration: { region: "us" },
      toolChannelId: "C123",
    });
    expect(
      await getMcpAuthSession(testApp(), provider.authSessionId),
    ).toBeUndefined();
    expect(slackApiOutbox.calls()).toEqual([]);
    expect(recordPendingAuth).toHaveBeenCalledWith(pendingAuth);
    expect(abortAgent).toHaveBeenCalledTimes(1);
  });

  it("restores the prior pending attempt when private link delivery fails", async () => {
    await seedAuthPausedTurn("run_old");
    queueSlackApiError("chat.postEphemeral", { error: "channel_not_found" });
    queueSlackApiError("conversations.open", { error: "user_not_found" });
    const abortAgent = vi.fn();
    const recordPendingAuth = vi.fn();
    const previousPendingAuth: ConversationPendingAuthState = {
      authSessionId: "auth_old",
      kind: "mcp",
      provider: PROVIDER,
      actorId: "U123",
      sessionId: "run_old",
      linkSentAtMs: 1,
    };

    const orchestration = createMcpAuthOrchestration(testApp(), {
      abortAgent,
      conversationId: CONVERSATION_ID,
      sessionId: "run_new",
      actorId: "U123",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      pendingAuth: previousPendingAuth,
      getConfiguration: () => ({}),
      recordPendingAuth,
    });

    const provider = await redirect(
      await orchestration.authProviderFactory(plugin()),
    );

    await expect(
      orchestration.onAuthorizationRequired(PROVIDER),
    ).rejects.toThrow(
      `Unable to deliver MCP authorization link for plugin "${PROVIDER}"`,
    );

    expect(recordPendingAuth).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ authSessionId: provider.authSessionId }),
    );
    expect(recordPendingAuth).toHaveBeenNthCalledWith(2, previousPendingAuth);
    expect(
      await getMcpAuthSession(testApp(), provider.authSessionId),
    ).toBeUndefined();
    expect(
      await getTurnRecord(testApp(), CONVERSATION_ID, "run_old"),
    ).toMatchObject({ state: "paused" });
    expect(abortAgent).not.toHaveBeenCalled();
  });
});
