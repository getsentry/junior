import { getAppContext } from "@/app/context";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createSlackSource } from "@sentry/junior-plugin-api";
import {
  createPluginAuthOrchestration,
  PluginAuthorizationPauseError,
  PluginCredentialFailureError,
} from "@/chat/services/plugin-auth-orchestration";
import { AuthorizationFlowDisabledError } from "@/chat/services/auth-pause";
import type { UserTokenStore } from "@/chat/credentials/user-token-store";
import { installTestAppContext } from "../../fixtures/app-context";
import { useDatabase } from "../../fixtures/sql";

useDatabase();

const {
  formatProviderLabel,
  startOAuthFlow,
  unlinkProvider,
  abandonTurnRecord,
} = vi.hoisted(() => ({
  formatProviderLabel: vi.fn((_app: unknown, provider: string) => provider),
  startOAuthFlow: vi.fn(),
  unlinkProvider: vi.fn(),
  abandonTurnRecord: vi.fn(),
}));

vi.mock("@/chat/oauth-flow", () => ({
  formatProviderLabel,
  startOAuthFlow,
}));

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

vi.mock("@/chat/credentials/unlink-provider", () => ({
  unlinkProvider,
}));

vi.mock("@/chat/task-execution/turn-cursor", () => ({
  abandonTurnRecord,
}));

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

const slackSource = createSlackSource({
  teamId: "T123",
  channelId: "C123",
  messageTs: "1700000000.source",
  threadTs: "1700000000.000000",
  visibility: "private",
});

describe("createPluginAuthOrchestration", () => {
  beforeEach(() => {
    formatProviderLabel.mockClear();
    installTestAppContext({
      pluginConfig: {
        inlineManifests: [
          oauthPlugin("sentry", "sentry.io"),
          oauthPlugin("github", "api.github.com"),
        ],
      },
    });
    startOAuthFlow.mockReset();
    unlinkProvider.mockReset();
    abandonTurnRecord.mockReset();
  });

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
    startOAuthFlow.mockResolvedValue({
      ok: true,
      delivery: { channelId: "D123" },
    });

    const tokens = tokenStore();
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      actorId: "U123",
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

    expect(startOAuthFlow).toHaveBeenCalledWith(
      expect.anything(),
      "sentry",
      expect.objectContaining({
        actorId: "U123",
        source: slackSource,
      }),
    );
    expect(unlinkProvider).not.toHaveBeenCalled();
  });

  it("starts oauth when exit code is 0 (pipe-masked failure)", async () => {
    // Regression: `sentry org list | head` exits 0 even though sentry exited 30.
    // Auth must still trigger based on the structured egress signal alone.
    startOAuthFlow.mockResolvedValue({
      ok: true,
      delivery: { channelId: "D123" },
    });

    const tokens = tokenStore();
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      actorId: "U123",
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

    expect(startOAuthFlow).toHaveBeenCalledWith(
      expect.anything(),
      "sentry",
      expect.anything(),
    );
  });

  it("returns AuthorizationFlowDisabledError when flow is disabled", async () => {
    const abortAgent = vi.fn();
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent,
      actorId: "U123",
      userTokenStore: tokenStore(),
      interactiveAuthEnabled: false,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toBeInstanceOf(AuthorizationFlowDisabledError);

    expect(startOAuthFlow).not.toHaveBeenCalled();
    expect(abortAgent).not.toHaveBeenCalled();
  });

  it("returns AuthorizationFlowDisabledError when no actor and flow is disabled", async () => {
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      interactiveAuthEnabled: false,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toBeInstanceOf(AuthorizationFlowDisabledError);

    expect(startOAuthFlow).not.toHaveBeenCalled();
  });

  it("starts oauth before throwing pause error without unlinking stored token", async () => {
    const order: string[] = [];
    const tokens = tokenStore();
    const abortAgent = vi.fn();

    startOAuthFlow.mockImplementation(async () => {
      order.push("oauth");
      return { ok: true, delivery: { channelId: "D123" } };
    });

    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent,
      actorId: "U123",
      userTokenStore: tokens,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toBeInstanceOf(PluginAuthorizationPauseError);

    // OAuth starts but the stored token is NOT deleted: a 401 from the upstream
    // may be caused by scope/org mismatch rather than an invalid credential.
    // The new OAuth flow overwrites the token on completion; proactive deletion
    // destroys a working connection and causes the re-auth loop.
    expect(order).toEqual(["oauth"]);
    expect(unlinkProvider).not.toHaveBeenCalled();
    expect(abortAgent).toHaveBeenCalledTimes(1);
  });

  it("fails before starting oauth when pending auth cannot be recorded", async () => {
    const abortAgent = vi.fn();
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent,
      conversationId: "slack:C123:1700000000.000000",
      sessionId: "run_new",
      actorId: "U123",
      userTokenStore: tokenStore(),
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toThrow(
      'Missing pending auth recorder for plugin authorization pause "sentry"',
    );

    expect(startOAuthFlow).not.toHaveBeenCalled();
    expect(unlinkProvider).not.toHaveBeenCalled();
    expect(abortAgent).not.toHaveBeenCalled();
  });

  it("keeps the stored token when oauth start fails", async () => {
    startOAuthFlow.mockResolvedValue({ ok: false, error: "Missing base URL" });

    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      userTokenStore: tokenStore(),
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ auth_required: sentryAuthSignal }),
    ).rejects.toThrow("Missing base URL");

    expect(unlinkProvider).not.toHaveBeenCalled();
  });

  it("preserves the user request on the auth pause", async () => {
    startOAuthFlow.mockResolvedValue({
      ok: true,
      delivery: { channelId: "D123" },
    });

    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      actorId: "U123",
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
    startOAuthFlow.mockResolvedValue({
      ok: true,
      delivery: { channelId: "D123" },
    });

    const tokens = tokenStore();
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      userTokenStore: tokens,
    });

    await expect(
      orchestration.maybeHandleAuthSignal({
        exit_code: 128,
        stderr: "fatal: unable to access repository",
        auth_required: githubWriteSignal,
      }),
    ).rejects.toBeInstanceOf(PluginAuthorizationPauseError);

    expect(startOAuthFlow).toHaveBeenCalledWith(
      expect.anything(),
      "github",
      expect.objectContaining({
        actorId: "U123",
      }),
    );
    expect(unlinkProvider).not.toHaveBeenCalled();
  });

  it("sends a fresh link when the pending auth belongs to a previous session", async () => {
    startOAuthFlow.mockResolvedValue({
      ok: true,
      delivery: { channelId: "D123" },
    });
    const recordPendingAuth = vi.fn();

    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      conversationId: "slack:C123:1700000000.000000",
      sessionId: "run_new",
      actorId: "U123",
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

    expect(startOAuthFlow).toHaveBeenCalledWith(
      expect.anything(),
      "sentry",
      expect.objectContaining({
        resumeSessionId: "run_new",
      }),
    );
    expect(recordPendingAuth).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "plugin",
        provider: "sentry",
        actorId: "U123",
        sessionId: "run_new",
      }),
    );
    expect(abandonTurnRecord).toHaveBeenCalledWith(getAppContext(), {
      conversationId: "slack:C123:1700000000.000000",
      turnId: "run_old",
      errorMessage:
        "Abandoned by a newer auth-blocked request in the same conversation.",
    });
  });

  it("throws PluginCredentialFailureError for signals without oauth authorization", async () => {
    // Installation-read grant has no authorization field — not user-OAuth-able.
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      actorId: "U123",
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

    expect(startOAuthFlow).not.toHaveBeenCalled();
  });

  it("fails when the app has no OAuth config for the provider", async () => {
    const unconfiguredSignal = {
      provider: "linear",
      grant: { name: "default", access: "read" as const },
      authorization: { type: "oauth" as const, provider: "linear" },
      createdAtMs: Date.now(),
    };
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      actorId: "U123",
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
      createPluginAuthOrchestration(getAppContext(), {
        abortAgent: vi.fn(),
      }).maybeHandleAuthSignal({ auth_required: unconfiguredSignal }),
      {
        provider: "linear",
        message:
          "linear credentials are required. Please connect your linear account and try again.",
      },
    );
    expect(startOAuthFlow).not.toHaveBeenCalled();
  });

  it("asks for a direct message when no private channel takes the link", async () => {
    startOAuthFlow.mockResolvedValue({ ok: true });
    const abortAgent = vi.fn();
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent,
      actorId: "U123",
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
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      actorId: "U123",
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

    expect(startOAuthFlow).not.toHaveBeenCalled();
  });

  it("preserves unavailable auth signal messages without starting oauth", async () => {
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      actorId: "U123",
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

    expect(startOAuthFlow).not.toHaveBeenCalled();
  });

  it("preserves no-oauth auth signal messages when authorization flow is disabled", async () => {
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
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

    expect(startOAuthFlow).not.toHaveBeenCalled();
  });

  it("no-ops when no auth_required field is in the result", async () => {
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
      actorId: "U123",
      userTokenStore: tokenStore(),
    });

    // exit_code non-zero, auth-like text — but no structured signal
    await expect(
      orchestration.maybeHandleAuthSignal({
        exit_code: 1,
        stderr: "401 unauthorized bad credentials missing scope",
      }),
    ).resolves.toBeUndefined();

    expect(startOAuthFlow).not.toHaveBeenCalled();
  });

  it("no-ops when result is empty", async () => {
    const orchestration = createPluginAuthOrchestration(getAppContext(), {
      abortAgent: vi.fn(),
    });

    await expect(
      orchestration.maybeHandleAuthSignal({ exit_code: 0 }),
    ).resolves.toBeUndefined();

    expect(startOAuthFlow).not.toHaveBeenCalled();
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
      const orchestration = createPluginAuthOrchestration(getAppContext(), {
        abortAgent: vi.fn(),
        actorId: "U123",
        userTokenStore: tokenStore(),
      });

      await expect(
        orchestration.maybeHandleAuthSignal(input),
      ).resolves.toBeUndefined();
    }

    expect(startOAuthFlow).not.toHaveBeenCalled();
  });
});
