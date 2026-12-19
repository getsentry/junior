import path from "node:path";
import { describe, expect, it } from "vitest";
import { createSlackSource } from "@sentry/junior-plugin-api";
import type { OAuthClientProvider } from "@modelcontextprotocol/sdk/client/auth.js";
import { getMcpAuthSession, putMcpAuthSession } from "@/chat/mcp/auth-store";
import { StateBackedMcpOAuthClientProvider } from "@/chat/mcp/oauth-provider";
import { createMcpAuthOrchestration } from "@/chat/services/mcp-auth-orchestration";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
import type { PluginDefinition } from "@/chat/plugins/types";
import { useAppContext } from "../../fixtures/app-context";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const PROVIDER = "eval-auth";
const AUTHORIZATION_URL = "https://eval-auth.example.test/authorize?state=1";
const THREAD_ID = "local:cli:conversation-1";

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

async function redirect(
  provider: OAuthClientProvider | undefined,
): Promise<StateBackedMcpOAuthClientProvider> {
  if (!(provider instanceof StateBackedMcpOAuthClientProvider)) {
    throw new Error("Expected a user OAuth provider");
  }
  await provider.redirectToAuthorization(new URL(AUTHORIZATION_URL));
  return provider;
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
    const orchestration = createMcpAuthOrchestration(testApp(), {
      threadId: THREAD_ID,
      sessionId: "scheduled:sched_1:1000",
      actorId: "U123",
      channelId: "C123",
      source: slackSource,
      threadTs: "1700000000.000000",
      userMessage: "<scheduled-automation-run />",
      getConfiguration: () => ({}),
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
  });

  it("does not enter the user OAuth pause path for bot-authenticated providers", async () => {
    const orchestration = createMcpAuthOrchestration(testApp(), {
      threadId: THREAD_ID,
      sessionId: "run_bot",
      actorId: "U123",
      channelId: "C123",
      source: slackSource,
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      getConfiguration: () => ({}),
    });

    const provider = await orchestration.authProviderFactory(botAuthPlugin());
    expect(provider).toBeDefined();
    expect(provider).not.toBeInstanceOf(StateBackedMcpOAuthClientProvider);

    await expect(
      orchestration.onAuthorizationRequired("bot-mcp"),
    ).resolves.toBe(false);

    expect(slackApiOutbox.calls()).toEqual([]);
    expect(orchestration.getPendingPause("bot-mcp")).toBeUndefined();
  });

  it("updates the surviving attempt when reusing a pending link", async () => {
    await putMcpAuthSession(testApp(), {
      schemaVersion: 2,
      authSessionId: "auth_existing",
      provider: PROVIDER,
      userId: "U123",
      threadId: THREAD_ID,
      sessionId: "run_1",
      userMessage: "use MCP",
      authorizationUrl: AUTHORIZATION_URL,
      createdAtMs: Date.now(),
      updatedAtMs: Date.now(),
    });

    const orchestration = createMcpAuthOrchestration(testApp(), {
      threadId: THREAD_ID,
      sessionId: "run_1",
      actorId: "U123",
      channelId: "C123",
      threadTs: "1700000000.000000",
      userMessage: "use MCP",
      getConfiguration: () => ({ region: "us" }),
      coreTurn: {
        threadId: THREAD_ID,
        turnId: "run_1",
        reusableLink: async () => ({
          authSessionId: "auth_existing",
          expiresAtMs: Date.now() + 60_000,
        }),
      },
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
    expect(orchestration.getPendingPause(PROVIDER)?.disposition).toBe(
      "link_already_sent",
    );
  });
});
