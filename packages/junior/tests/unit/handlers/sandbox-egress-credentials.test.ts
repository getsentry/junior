import type { StateAdapter } from "chat";
import { describe, expect, it, vi } from "vitest";
import {
  defineJuniorPlugin,
  type IssueCredentialHookContext,
  type PluginCredentialResult,
} from "@sentry/junior-plugin-api";
import type { AppContext } from "@/app/context";
import {
  SandboxEgressCredentialError,
  sandboxEgressCredentialLease,
} from "@/chat/sandbox/egress/credentials";
import type { PluginOAuthConfig } from "@/chat/plugins/types";
import {
  createTestAppContext,
  useAppContext,
  type TestAppContextInput,
} from "../../fixtures/app-context";
import { readProxyProperty } from "../../fixtures/proxy-property";

const PROVIDER = "sentry";

function sentryManifest(oauth?: Partial<PluginOAuthConfig>) {
  return {
    name: PROVIDER,
    displayName: "Sentry",
    description: "Sentry",
    configKeys: [],
    credentials: {
      type: "oauth-bearer" as const,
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
  };
}

// An app whose sentry plugin owns sentry.io, with this OAuth config. With
// `issueCredential`, the plugin issues credentials instead of the broker.
function sentryPlugin(
  oauth?: Partial<PluginOAuthConfig>,
  issueCredential?: (
    ctx: IssueCredentialHookContext,
  ) => PluginCredentialResult | Promise<PluginCredentialResult>,
): TestAppContextInput {
  return {
    pluginConfig: {
      inlineManifests: [{ manifest: sentryManifest(oauth) }],
    },
    ...(issueCredential
      ? {
          plugins: [
            defineJuniorPlugin({
              manifest: sentryManifest(oauth),
              hooks: { issueCredential },
            }),
          ],
        }
      : undefined),
  };
}

/** The app with a state whose user token reads fail with `error`. */
function withFailingTokenReads(app: AppContext, error: Error): AppContext {
  const state = new Proxy(app.state, {
    get(target, prop) {
      if (prop === "get") {
        return async (key: string) => {
          if (key.startsWith("oauth-token:")) throw error;
          return await target.get(key);
        };
      }
      const value = readProxyProperty(target, prop);
      return typeof value === "function" ? value.bind(target) : value;
    },
  }) satisfies StateAdapter;
  return { ...app, state };
}

const testApp = useAppContext(sentryPlugin());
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
    const app = createTestAppContext(
      sentryPlugin({ scope: "event:read org:read" }),
    );

    const selection = brokerGrant();
    await expect(
      sandboxEgressCredentialLease(
        app,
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
    vi.stubEnv("SENTRY_AUTH_TOKEN", "");
    const app = testApp();

    await expect(
      sandboxEgressCredentialLease(
        app,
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
    const app = withFailingTokenReads(
      createTestAppContext(sentryPlugin({ scope: "event:read" })),
      new Error("token store unavailable"),
    );

    await expect(
      sandboxEgressCredentialLease(
        app,
        PROVIDER,
        brokerGrant(),
        credentialContext(),
      ),
    ).rejects.toThrow("token store unavailable");
  });

  it("converts plugin unavailable results to unavailable credential errors", async () => {
    const app = createTestAppContext(
      sentryPlugin({ scope: "read" }, () => ({
        type: "unavailable",
        message: "plugin cannot issue credential for this actor",
      })),
    );

    const pluginSelection = {
      grant: { name: "user-write", access: "write" as const },
      source: "plugin" as const,
    };
    await expect(
      sandboxEgressCredentialLease(
        app,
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
    const issuePluginCredential = vi.fn(() => ({
      type: "lease" as const,
      lease: {
        expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
        headerTransforms: [
          {
            domain: "sentry.io",
            headers: { Authorization: "Bearer scoped-token" },
          },
        ],
      },
    }));
    const app = createTestAppContext(
      sentryPlugin(undefined, issuePluginCredential),
    );
    const setState = vi.spyOn(app.state, "set");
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
      app,
      PROVIDER,
      first,
      credentialContext(),
    );
    await sandboxEgressCredentialLease(app, PROVIDER, first, secondContext);
    await sandboxEgressCredentialLease(
      app,
      PROVIDER,
      first,
      credentialContext(),
    );

    expect(issuePluginCredential).toHaveBeenCalledTimes(1);
    expect(setState.mock.calls.map(([key]) => key)).toEqual([
      "sandbox-egress-lease:sentry:installation-write:shared",
    ]);
  });

  it("does not remember user grants on the host", async () => {
    const issuePluginCredential = vi.fn(
      (input: IssueCredentialHookContext) => ({
        type: "lease" as const,
        lease: {
          expiresAt: new Date(Date.now() + 30 * 60_000).toISOString(),
          headerTransforms: [
            {
              domain: "sentry.io",
              headers: {
                Authorization: `Bearer ${
                  "userId" in input.actor && input.actor.userId === "U999"
                    ? "user-token-u999"
                    : "user-token-u123"
                }`,
              },
            },
          ],
        },
      }),
    );
    const app = createTestAppContext(
      sentryPlugin(undefined, issuePluginCredential),
    );
    const setState = vi.spyOn(app.state, "set");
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
      app,
      PROVIDER,
      grant,
      credentialContext(),
    );
    await sandboxEgressCredentialLease(
      app,
      PROVIDER,
      grant,
      credentialContext(),
    );
    await sandboxEgressCredentialLease(app, PROVIDER, grant, otherActor);

    expect(issuePluginCredential).toHaveBeenCalledTimes(3);
    expect(setState).not.toHaveBeenCalled();
  });

  it("issues user grants from the live credential subject on system runs", async () => {
    const issuePluginCredential = vi.fn(
      (input: IssueCredentialHookContext) => ({
        type: "lease" as const,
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
    const app = createTestAppContext(
      sentryPlugin(undefined, issuePluginCredential),
    );
    const setState = vi.spyOn(app.state, "set");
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

    await sandboxEgressCredentialLease(app, PROVIDER, grant, firstSubject);
    await sandboxEgressCredentialLease(app, PROVIDER, grant, firstSubject);
    await sandboxEgressCredentialLease(app, PROVIDER, grant, secondSubject);

    expect(issuePluginCredential).toHaveBeenCalledTimes(3);
    expect(setState).not.toHaveBeenCalled();
  });
});
