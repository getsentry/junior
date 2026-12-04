import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  createLocalSource,
  createSlackSource,
} from "@sentry/junior-plugin-api";
import {
  createPluginAuthOrchestration,
  PluginAuthorizationPauseError,
  PluginCredentialFailureError,
} from "@/chat/services/plugin-auth-orchestration";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
import type { UserTokenStore } from "@/chat/credentials/user-token-store";
import { parseOAuthStatePayload } from "@/chat/oauth-flow";
import {
  getTurnRecord,
  upsertTurnRecord,
} from "@/chat/task-execution/turn-cursor";
import { useAppContext } from "../../fixtures/app-context";
import { slackApiOutbox } from "../../fixtures/slack-api-outbox";
import { useDatabase } from "../../fixtures/sql";
import { queueSlackApiError } from "../../msw/handlers/slack-api";

useDatabase();

// An OAuth provider plugin, as an app installs it from its manifest.
function oauthPlugin(name: string, domain: string) {
  return {
    manifest: {
      name,
      displayName: name,
      description: `${name} plugin`,
      configKeys: [],
      credentials: { type: "oauth-bearer" as const, domains: [domain] },
      oauth: {
        clientIdEnv: `${name.toUpperCase()}_CLIENT_ID`,
        clientSecretEnv: `${name.toUpperCase()}_CLIENT_SECRET`,
        authorizeEndpoint: `https://${domain}/oauth/authorize`,
        tokenEndpoint: `https://${domain}/oauth/token`,
      },
    },
  };
}

// A credential plugin with a static token and no OAuth flow.
function credentialPlugin(name: string, domain: string) {
  return {
    manifest: {
      name,
      displayName: name,
      description: `${name} plugin`,
      configKeys: [],
      credentials: {
        type: "oauth-bearer" as const,
        domains: [domain],
        authTokenEnv: `${name.toUpperCase()}_TOKEN`,
      },
    },
  };
}

function tokenStore(): UserTokenStore {
  return {
    get: vi.fn(),
    set: vi.fn(),
    delete: vi.fn(),
    withRefresh: vi.fn(async (_userId, _provider, callback) => callback()),
  };
}

const sentryAuthSignal = {
  provider: "sentry",
  grant: { name: "default", access: "read" as const },
  authorization: { type: "oauth" as const, provider: "sentry" },
  createdAtMs: Date.now(),
};

const githubWriteSignal = {
  provider: "github",
  grant: { name: "user-write", access: "write" as const },
  authorization: { type: "oauth" as const, provider: "github" },
  createdAtMs: Date.now(),
};

const CONVERSATION_ID = "local:cli:conversation-1";
const TEST_ACTOR = {
  platform: "slack",
  teamId: "T123",
  userId: "U123",
} as const;

const slackSource = createSlackSource({
  teamId: "T123",
  channelId: "C123",
  messageTs: "1700000000.source",
  threadTs: "1700000000.000000",
  visibility: "private",
});

describe("createPluginAuthOrchestration", () => {
  const testApp = useAppContext({
    env: { JUNIOR_BASE_URL: "https://junior.example.com" },
    pluginConfig: {
      inlineManifests: [
        oauthPlugin("sentry", "sentry.io"),
        oauthPlugin("github", "api.github.com"),
        credentialPlugin("linear", "api.linear.app"),
      ],
    },
  });
  beforeEach(() => {
    // `startOAuthFlow` reads the client id from `process.env`.
    vi.stubEnv("SENTRY_CLIENT_ID", "sentry-client-id");
    vi.stubEnv("GITHUB_CLIENT_ID", "github-client-id");
  });

  /** Authorization links that Junior sent by direct message, oldest first. */
  function directAuthorizationLinks(): URL[] {
    return slackApiOutbox.messages().flatMap((call) => {
      const blocks = (call.params["blocks"] ?? []) as Array<{
        accessory?: { action_id?: string; url?: string };
      }>;
      const url = blocks.find(
        (block) => block.accessory?.action_id === "oauth_connect",
      )?.accessory?.url;
      return url ? [new URL(url)] : [];
    });
  }

  /** The OAuth state that a sent authorization link carries. */
  async function sentOAuthState(link: URL) {
    return parseOAuthStatePayload(
      await testApp().state.get(
        `oauth-state:${link.searchParams.get("state")}`,
      ),
    );
  }

  async function expectPluginCredentialFailure(
    promise: Promise<unknown>,
    expected: { message: string; provider: string },
  ): Promise<void> {
    let caught: unknown;
    try {
      await promise;
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(PluginCredentialFailureError);
    expect(caught).toMatchObject(expected);
  }

  it("starts oauth for sentry when auth_required signal is present", async () => {
    const tokens = tokenStore();
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      actor: TEST_ACTOR,
      source: slackSource,
      userTokenStore: tokens,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({
        exit_code: 30,
        stdout: "",
        auth_required: sentryAuthSignal,
      }),
    ).rejects.toBeInstanceOf(PluginAuthorizationPauseError);

    const [link] = directAuthorizationLinks();
    expect(`${link?.origin}${link?.pathname}`).toBe(
      "https://sentry.io/oauth/authorize",
    );
    expect(await sentOAuthState(link!)).toMatchObject({
      userId: "U123",
      provider: "sentry",
      source: slackSource,
    });
    expect(tokens.delete).not.toHaveBeenCalled();
  });

  it("starts oauth when exit code is 0 (pipe-masked failure)", async () => {
    // Regression: `sentry org list | head` exits 0 even though sentry exited 30.
    // Auth must still trigger based on the structured egress signal alone.
    const tokens = tokenStore();
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokens,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({
        exit_code: 0,
        stdout:
          '"junior-auth-required provider=sentry grant=default access=read 401 unauthorized"',
        auth_required: sentryAuthSignal,
      }),
    ).rejects.toBeInstanceOf(PluginAuthorizationPauseError);

    expect(directAuthorizationLinks()).toHaveLength(1);
  });

  it("returns AuthorizationFlowDisabledError when flow is disabled", async () => {
    const abortAgent = vi.fn();
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent,
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokenStore(),
      interactiveAuthEnabled: false,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toBeInstanceOf(AuthorizationFlowDisabledError);

    expect(slackApiOutbox.calls()).toEqual([]);
    expect(abortAgent).not.toHaveBeenCalled();
  });

  it("returns AuthorizationFlowDisabledError when no actor and flow is disabled", async () => {
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      interactiveAuthEnabled: false,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toBeInstanceOf(AuthorizationFlowDisabledError);

    expect(slackApiOutbox.calls()).toEqual([]);
  });

  it("starts oauth before throwing pause error without unlinking stored token", async () => {
    const tokens = tokenStore();
    const abortAgent = vi.fn();

    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent,
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokens,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toBeInstanceOf(PluginAuthorizationPauseError);

    // OAuth starts but the stored token is NOT deleted: a 401 from the upstream
    // may be caused by scope/org mismatch rather than an invalid credential.
    // The new OAuth flow overwrites the token on completion; proactive deletion
    // destroys a working connection and causes the re-auth loop.
    expect(directAuthorizationLinks()).toHaveLength(1);
    expect(tokens.delete).not.toHaveBeenCalled();
    expect(abortAgent).toHaveBeenCalledTimes(1);
  });

  it("fails before starting oauth when pending auth cannot be recorded", async () => {
    const abortAgent = vi.fn();
    const tokens = tokenStore();
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent,
      conversationId: CONVERSATION_ID,
      sessionId: "run_new",
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokens,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toThrow(
      'Missing pending auth recorder for plugin authorization pause "sentry"',
    );

    expect(slackApiOutbox.calls()).toEqual([]);
    expect(tokens.delete).not.toHaveBeenCalled();
    expect(abortAgent).not.toHaveBeenCalled();
  });

  it("keeps the stored token when oauth start fails", async () => {
    vi.stubEnv("SENTRY_CLIENT_ID", "");
    const tokens = tokenStore();

    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokens,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toThrow("Missing SENTRY_CLIENT_ID environment variable");

    expect(tokens.delete).not.toHaveBeenCalled();
  });

  it("preserves the user request on the auth pause", async () => {
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      actor: TEST_ACTOR,
      userMessage: "Create the requested issue",
      userTokenStore: tokenStore(),
    });

    let caught: unknown;
    try {
      await orchestration.maybeHandleAuthSignal({
        auth_required: githubWriteSignal,
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(PluginAuthorizationPauseError);
    expect(caught).toMatchObject({ requestText: "Create the requested issue" });
  });

  it("starts oauth for GitHub write grant signal", async () => {
    const tokens = tokenStore();
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokens,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({
        exit_code: 128,
        stderr: "fatal: unable to access repository",
        auth_required: githubWriteSignal,
      }),
    ).rejects.toBeInstanceOf(PluginAuthorizationPauseError);

    const [link] = directAuthorizationLinks();
    expect(`${link?.origin}${link?.pathname}`).toBe(
      "https://api.github.com/oauth/authorize",
    );
    expect(await sentOAuthState(link!)).toMatchObject({
      userId: "U123",
      provider: "github",
    });
    expect(tokens.delete).not.toHaveBeenCalled();
  });

  it("sends a fresh link when the pending auth belongs to a previous session", async () => {
    await upsertTurnRecord(testApp(), {
      conversationId: CONVERSATION_ID,
      turnId: "run_old",
      sliceId: 1,
      source: createLocalSource(CONVERSATION_ID),
      state: "paused",
      resumeReason: "auth",
      piMessages: [],
    });
    const recordPendingAuth = vi.fn();

    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      conversationId: CONVERSATION_ID,
      sessionId: "run_new",
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokenStore(),
      pendingAuth: {
        kind: "plugin",
        provider: "sentry",
        actorId: "U123",
        sessionId: "run_old",
        linkSentAtMs: Date.now(),
      },
      recordPendingAuth,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toBeInstanceOf(PluginAuthorizationPauseError);

    const [link] = directAuthorizationLinks();
    expect(await sentOAuthState(link!)).toMatchObject({
      resumeConversationId: CONVERSATION_ID,
      resumeSessionId: "run_new",
    });
    expect(recordPendingAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "plugin",
        provider: "sentry",
        actorId: "U123",
        sessionId: "run_new",
      }),
    );
    expect(
      await getTurnRecord(testApp(), CONVERSATION_ID, "run_old"),
    ).toMatchObject({
      state: "abandoned",
      errorMessage:
        "Abandoned by a newer auth-blocked request in the same conversation.",
    });
  });

  it("throws PluginCredentialFailureError for signals without oauth authorization", async () => {
    // Installation-read grant has no authorization field — not user-OAuth-able.
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokenStore(),
    });

    await expectPluginCredentialFailure(
      orchestration.maybeHandleAuthSignal({
        auth_required: {
          provider: "github",
          grant: { name: "installation-read", access: "read" as const },
          createdAtMs: Date.now(),
          // no authorization field
        },
      }),
      {
        provider: "github",
        message:
          "github credentials are required but no OAuth flow is available for this provider.",
      },
    );

    expect(slackApiOutbox.calls()).toEqual([]);
  });

  it("fails when the app has no OAuth config for the provider", async () => {
    const unconfiguredSignal = {
      provider: "linear",
      grant: { name: "default", access: "read" as const },
      authorization: { type: "oauth" as const, provider: "linear" },
      createdAtMs: Date.now(),
    };
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokenStore(),
    });

    await expectPluginCredentialFailure(
      orchestration.maybeHandleAuthSignal({
        auth_required: unconfiguredSignal,
      }),
      {
        provider: "linear",
        message:
          "linear credentials are required but the provider is not configured for OAuth.",
      },
    );

    // Without an actor, the missing actor wins over the missing OAuth config.
    await expectPluginCredentialFailure(
      createPluginAuthOrchestration(testApp(), {
        abortAgent: vi.fn(),
      }).maybeHandleAuthSignal({ auth_required: unconfiguredSignal }),
      {
        provider: "linear",
        message:
          "linear credentials are required. Please connect your linear account and try again.",
      },
    );
    expect(slackApiOutbox.calls()).toEqual([]);
  });

  it("asks for a direct message when no private channel takes the link", async () => {
    queueSlackApiError("conversations.open", { error: "user_not_found" });
    const abortAgent = vi.fn();
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent,
      actorId: "U123",
      actor: TEST_ACTOR,
      source: slackSource,
      userTokenStore: tokenStore(),
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toThrow(
      new Error(
        "I need to connect your sentry account first, but I wasn't able to send you a private authorization link. Please send me a direct message and try again.",
      ),
    );
    expect(abortAgent).not.toHaveBeenCalled();
  });

  it("preserves auth signal messages when no oauth authorization is available", async () => {
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokenStore(),
    });

    await expectPluginCredentialFailure(
      orchestration.maybeHandleAuthSignal({
        auth_required: {
          provider: "github",
          grant: { name: "installation-read", access: "read" as const },
          createdAtMs: Date.now(),
          message: "Missing GITHUB_APP_ID",
        },
      }),
      { provider: "github", message: "Missing GITHUB_APP_ID" },
    );

    expect(slackApiOutbox.calls()).toEqual([]);
  });

  it("preserves unavailable auth signal messages without starting oauth", async () => {
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokenStore(),
    });

    await expectPluginCredentialFailure(
      orchestration.maybeHandleAuthSignal({
        auth_required: {
          provider: "github",
          grant: { name: "installation-read", access: "read" as const },
          kind: "unavailable",
          createdAtMs: Date.now(),
          message: "Missing GITHUB_APP_ID",
        },
      }),
      { provider: "github", message: "Missing GITHUB_APP_ID" },
    );

    expect(slackApiOutbox.calls()).toEqual([]);
  });

  it("preserves no-oauth auth signal messages when authorization flow is disabled", async () => {
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      interactiveAuthEnabled: false,
    });

    await expectPluginCredentialFailure(
      orchestration.maybeHandleAuthSignal({
        auth_required: {
          provider: "github",
          grant: { name: "installation-read", access: "read" as const },
          createdAtMs: Date.now(),
          message: "Missing GITHUB_APP_ID",
        },
      }),
      { provider: "github", message: "Missing GITHUB_APP_ID" },
    );

    expect(slackApiOutbox.calls()).toEqual([]);
  });

  it("no-ops when no auth_required field is in the result", async () => {
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      actor: TEST_ACTOR,
      userTokenStore: tokenStore(),
    });

    // exit_code non-zero, auth-like text — but no structured signal
    await expect(
      orchestration.maybeHandleAuthSignal({
        exit_code: 1,
        stderr: "401 unauthorized bad credentials missing scope",
      }),
    ).resolves.toBeUndefined();

    expect(slackApiOutbox.calls()).toEqual([]);
  });

  it("no-ops when result is empty", async () => {
    const orchestration = createPluginAuthOrchestration(testApp(), {
      abortAgent: vi.fn(),
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ exit_code: 0 }),
    ).resolves.toBeUndefined();

    expect(slackApiOutbox.calls()).toEqual([]);
  });

  it("no-ops when auth_required signal fails schema validation", async () => {
    // provider ≠ authorization.provider → schema superRefine rejects it
    for (const input of [
      {
        auth_required: {
          provider: "github",
          grant: { name: "user-write", access: "write" },
          authorization: { type: "oauth", provider: "sentry" }, // mismatch
          createdAtMs: Date.now(),
        },
      },
      {
        auth_required: {
          provider: "linear",
          grant: { name: "user-write", access: "write" },
          authorization: { type: "oauth", provider: "github" }, // mismatch
          createdAtMs: Date.now(),
        },
      },
    ]) {
      const orchestration = createPluginAuthOrchestration(testApp(), {
        abortAgent: vi.fn(),
        actorId: "U123",
        userTokenStore: tokenStore(),
      });

      await expect(
        orchestration.maybeHandleAuthSignal(input),
      ).resolves.toBeUndefined();
    }

    expect(slackApiOutbox.calls()).toEqual([]);
  });
});
