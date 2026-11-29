import { getAppContext } from "@/app/context";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CredentialUnavailableError } from "@/chat/credentials/broker";
import {
  SandboxEgressCredentialError,
  sandboxEgressCredentialLease,
} from "@/chat/sandbox/egress/credentials";
import type { PluginOAuthConfig } from "@/chat/plugins/types";
import { installTestAppContext } from "../../fixtures/app-context";

const {
  hasEgressCredentialHooks,
  issuePluginCredential,
  issueProviderCredentialLease,
  getStateAdapter,
} = vi.hoisted(() => ({
  hasEgressCredentialHooks: vi.fn(),
  issuePluginCredential: vi.fn(),
  issueProviderCredentialLease: vi.fn(),
  getStateAdapter: vi.fn(),
}));

vi.mock("@/chat/plugins/credential-hooks", () => ({
  hasEgressCredentialHooks,
  selectPluginGrant: vi.fn(),
  issuePluginCredential,
}));
vi.mock("@/chat/capabilities/factory", () => ({
  createUserTokenStore: vi.fn(() => ({})),
  issueProviderCredentialLease,
}));
vi.mock("@/chat/state/adapter", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/chat/state/adapter")>()),
  getStateAdapter,
}));

const PROVIDER = "sentry";

// Install an app whose sentry plugin owns sentry.io, with this OAuth config.
function installSentryPlugin(oauth?: Partial<PluginOAuthConfig>): void {
  installTestAppContext({
    pluginConfig: {
      inlineManifests: [
        {
          manifest: {
            name: PROVIDER,
            displayName: "Sentry",
            description: "Sentry",
            configKeys: [],
            credentials: {
              type: "oauth-bearer",
              domains: ["sentry.io"],
              authTokenEnv: "SENTRY_AUTH_TOKEN",
            },
            ...(oauth
              ? {
                  oauth: {
                    clientIdEnv: "SENTRY_CLIENT_ID",
                    clientSecretEnv: "SENTRY_CLIENT_SECRET",
                    authorizeEndpoint: "https://sentry.io/oauth/authorize/",
                    tokenEndpoint: "https://sentry.io/oauth/token/",
                    ...oauth,
                  },
                }
              : undefined),
          },
        },
      ],
    },
  });
}

beforeEach(() => {
  installSentryPlugin();
});
const EGRESS_ID = "test-egress-id";

function brokerGrant() {
  return {
    grant: { name: "default", access: "read" as const, reason: "test" },
    source: "broker" as const,
  };
}

function credentialContext() {
  return {
    credentials: { actor: { type: "user" as const, userId: "U123" } },
    egressId: EGRESS_ID,
    expiresAtMs: Date.now() + 60_000,
    contextId: "ctx-test",
  };
}

describe("sandboxEgressCredentialLease — credential error normalization", () => {
  it("converts broker CredentialUnavailableError to auth_required with OAuth authorization", async () => {
    hasEgressCredentialHooks.mockReturnValue(false);
    installSentryPlugin({ scope: "event:read org:read" });
    issueProviderCredentialLease.mockRejectedValue(
      new CredentialUnavailableError(
        PROVIDER,
        "No sentry credentials available.",
      ),
    );
    const stateStub = {
      connect: vi.fn(),
      get: vi.fn(() => null),
      set: vi.fn(),
      delete: vi.fn(),
    };
    getStateAdapter.mockReturnValue(stateStub);

    const selection = brokerGrant();
    await expect(
      sandboxEgressCredentialLease(
        getAppContext(),
        PROVIDER,
        selection,
        credentialContext(),
      ),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof SandboxEgressCredentialError &&
        e.kind === "auth_required" &&
        e.provider === PROVIDER &&
        e.grant.name === "default" &&
        e.authorization?.type === "oauth" &&
        e.authorization?.provider === PROVIDER &&
        e.authorization?.scope === "event:read org:read",
    );
  });

  it("converts broker CredentialUnavailableError to auth_required without authorization when provider has no OAuth config", async () => {
    hasEgressCredentialHooks.mockReturnValue(false);
    issueProviderCredentialLease.mockRejectedValue(
      new CredentialUnavailableError(
        PROVIDER,
        "No sentry credentials available.",
      ),
    );
    const stateStub = {
      connect: vi.fn(),
      get: vi.fn(() => null),
      set: vi.fn(),
      delete: vi.fn(),
    };
    getStateAdapter.mockReturnValue(stateStub);

    await expect(
      sandboxEgressCredentialLease(
        getAppContext(),
        PROVIDER,
        brokerGrant(),
        credentialContext(),
      ),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof SandboxEgressCredentialError &&
        e.kind === "auth_required" &&
        e.provider === PROVIDER &&
        e.authorization === undefined, // no OAuth → no authorization on the error
    );
  });

  it("propagates non-credential broker errors unchanged", async () => {
    hasEgressCredentialHooks.mockReturnValue(false);
    const tokenStoreError = new Error("token store unavailable");
    issueProviderCredentialLease.mockRejectedValue(tokenStoreError);
    const stateStub = {
      connect: vi.fn(),
      get: vi.fn(() => null),
      set: vi.fn(),
      delete: vi.fn(),
    };
    getStateAdapter.mockReturnValue(stateStub);

    await expect(
      sandboxEgressCredentialLease(
        getAppContext(),
        PROVIDER,
        brokerGrant(),
        credentialContext(),
      ),
    ).rejects.toThrow("token store unavailable");
  });

  it("converts plugin unavailable results to unavailable credential errors", async () => {
    hasEgressCredentialHooks.mockReturnValue(true);
    installSentryPlugin({ scope: "read" });
    issuePluginCredential.mockResolvedValue({
      type: "unavailable",
      message: "plugin cannot issue credential for this actor",
    });
    const stateStub = {
      connect: vi.fn(),
      get: vi.fn(() => null),
      set: vi.fn(),
      delete: vi.fn(),
    };
    getStateAdapter.mockReturnValue(stateStub);

    const pluginSelection = {
      grant: { name: "user-write", access: "write" as const },
      source: "plugin" as const,
    };
    await expect(
      sandboxEgressCredentialLease(
        getAppContext(),
        PROVIDER,
        pluginSelection,
        credentialContext(),
      ),
    ).rejects.toSatisfy(
      (e: unknown) =>
        e instanceof SandboxEgressCredentialError &&
        e.kind === "unavailable" &&
        e.provider === PROVIDER &&
        e.grant.name === "user-write",
    );
  });

  it("reuses installation leases across sandboxes", async () => {
    hasEgressCredentialHooks.mockReturnValue(true);
    issuePluginCredential.mockClear();
    const state = new Map<string, unknown>();
    const stateStub = {
      connect: vi.fn(),
      get: vi.fn((key: string) => state.get(key)),
      set: vi.fn((key: string, value: unknown) => state.set(key, value)),
      delete: vi.fn((key: string) => state.delete(key)),
    };
    getStateAdapter.mockReturnValue(stateStub);
    issuePluginCredential.mockResolvedValue({
      type: "lease",
      lease: {
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        headerTransforms: [
          {
            domain: "sentry.io",
            headers: { Authorization: "Bearer scoped-token" },
          },
        ],
      },
    });
    const first = {
      grant: {
        name: "installation-write",
        access: "write" as const,
      },
      source: "plugin" as const,
    };
    const secondContext = {
      ...credentialContext(),
      egressId: "other-egress",
      contextId: "ctx-other",
    };

    await sandboxEgressCredentialLease(
      getAppContext(),
      PROVIDER,
      first,
      credentialContext(),
    );
    await sandboxEgressCredentialLease(
      getAppContext(),
      PROVIDER,
      first,
      secondContext,
    );
    await sandboxEgressCredentialLease(
      getAppContext(),
      PROVIDER,
      first,
      credentialContext(),
    );

    expect(issuePluginCredential).toHaveBeenCalledTimes(1);
    expect(stateStub.set.mock.calls.map(([key]) => key)).toEqual([
      "sandbox-egress-lease:sentry:installation-write:shared",
    ]);
  });

  it("does not remember user grants on the host", async () => {
    hasEgressCredentialHooks.mockReturnValue(true);
    issuePluginCredential.mockClear();
    const state = new Map<string, unknown>();
    const stateStub = {
      connect: vi.fn(),
      get: vi.fn((key: string) => state.get(key)),
      set: vi.fn((key: string, value: unknown) => state.set(key, value)),
      delete: vi.fn((key: string) => state.delete(key)),
    };
    getStateAdapter.mockReturnValue(stateStub);
    issuePluginCredential.mockImplementation(
      async (
        _app: unknown,
        input: { actor: { type?: string; userId?: string } },
      ) => ({
        type: "lease",
        lease: {
          expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
          headerTransforms: [
            {
              domain: "sentry.io",
              headers: {
                Authorization: `Bearer ${
                  input.actor.userId === "U999"
                    ? "user-token-u999"
                    : "user-token-u123"
                }`,
              },
            },
          ],
        },
      }),
    );
    const grant = {
      grant: {
        name: "user-write",
        access: "write" as const,
      },
      source: "plugin" as const,
    };
    const otherActor = {
      credentials: { actor: { type: "user" as const, userId: "U999" } },
      egressId: EGRESS_ID,
      expiresAtMs: Date.now() + 60_000,
      contextId: "ctx-other-user",
    };

    await sandboxEgressCredentialLease(
      getAppContext(),
      PROVIDER,
      grant,
      credentialContext(),
    );
    await sandboxEgressCredentialLease(
      getAppContext(),
      PROVIDER,
      grant,
      credentialContext(),
    );
    await sandboxEgressCredentialLease(
      getAppContext(),
      PROVIDER,
      grant,
      otherActor,
    );

    expect(issuePluginCredential).toHaveBeenCalledTimes(3);
    expect(stateStub.set).not.toHaveBeenCalled();
  });

  it("issues user grants from the live credential subject on system runs", async () => {
    hasEgressCredentialHooks.mockReturnValue(true);
    issuePluginCredential.mockClear();
    const state = new Map<string, unknown>();
    const stateStub = {
      connect: vi.fn(),
      get: vi.fn((key: string) => state.get(key)),
      set: vi.fn((key: string, value: unknown) => state.set(key, value)),
      delete: vi.fn((key: string) => state.delete(key)),
    };
    getStateAdapter.mockReturnValue(stateStub);
    issuePluginCredential.mockImplementation(
      async (input: { credentialSubject?: { userId?: string } }) => ({
        type: "lease",
        lease: {
          expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
          headerTransforms: [
            {
              domain: "sentry.io",
              headers: {
                Authorization: `Bearer ${
                  input.credentialSubject?.userId === "U999"
                    ? "user-token-u999"
                    : "user-token-u123"
                }`,
              },
            },
          ],
        },
      }),
    );
    const grant = {
      grant: {
        name: "user-write",
        access: "write" as const,
      },
      source: "plugin" as const,
    };
    const firstSubject = {
      credentials: {
        actor: { platform: "system" as const, name: "event" },
        subject: {
          type: "user" as const,
          userId: "U123",
          allowedWhen: "event-automation" as const,
          taskId: "task-1",
          binding: {
            type: "event-automation" as const,
            plugin: "github",
            taskId: "task-1",
            signature: "sig-1",
          },
        },
      },
      egressId: EGRESS_ID,
      expiresAtMs: Date.now() + 60_000,
      contextId: "ctx-subject-1",
    };
    const secondSubject = {
      ...firstSubject,
      credentials: {
        ...firstSubject.credentials,
        subject: {
          ...firstSubject.credentials.subject,
          userId: "U999",
          taskId: "task-2",
          binding: {
            ...firstSubject.credentials.subject.binding,
            taskId: "task-2",
            signature: "sig-2",
          },
        },
      },
      contextId: "ctx-subject-2",
    };

    await sandboxEgressCredentialLease(
      getAppContext(),
      PROVIDER,
      grant,
      firstSubject,
    );
    await sandboxEgressCredentialLease(
      getAppContext(),
      PROVIDER,
      grant,
      firstSubject,
    );
    await sandboxEgressCredentialLease(
      getAppContext(),
      PROVIDER,
      grant,
      secondSubject,
    );

    expect(issuePluginCredential).toHaveBeenCalledTimes(3);
    expect(stateStub.set).not.toHaveBeenCalled();
  });
});
