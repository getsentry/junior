import { afterEach, describe, expect, it, vi } from "vitest";
import type { InlinePluginManifestDefinition } from "@/chat/plugins/types";
import { installFreshAppContext } from "../../fixtures/app-context";

const USER_CREDENTIAL_CONTEXT = {
  actor: { type: "user" as const, userId: "U123" },
};

vi.mock("@/chat/capabilities/catalog", () => ({
  logCapabilityCatalogLoadedOnce: vi.fn(),
}));

// Install an app with these plugins, and spy on its broker creation.
async function installPlugins(
  inlineManifests: InlinePluginManifestDefinition[],
  broker: { issue: () => Promise<unknown> },
) {
  const { catalog } = await installFreshAppContext({
    pluginConfig: { inlineManifests },
  });
  return vi
    .spyOn(catalog, "createBroker")
    .mockReturnValue(broker as ReturnType<typeof catalog.createBroker>);
}

describe("capability factory", () => {
  afterEach(() => {
    vi.resetModules();
  });

  it("uses normal plugin brokers for credential providers", async () => {
    const broker = {
      issue: vi.fn(async () => ({
        id: "lease-1",
        provider: "example",
        env: {},
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })),
    };
    const createBroker = await installPlugins(
      [
        {
          manifest: {
            name: "example",
            displayName: "Example",
            description: "Example",
            configKeys: [],
            domains: ["api.example.com"],
            envVars: { EXAMPLE_API_HEADER: {} },
            apiHeaders: {
              Authorization: "Bearer ${EXAMPLE_API_HEADER}",
              "X-Api-Version": "2026-01-01",
            },
            commandEnv: {
              EXAMPLE_API_KEY: "host_managed_credential",
            },
          },
        },
      ],
      broker,
    );

    const { issueProviderCredentialLease } =
      await import("@/chat/capabilities/factory");
    const { getAppContext } = await import("@/app/context");
    const lease = await issueProviderCredentialLease(getAppContext(), {
      context: USER_CREDENTIAL_CONTEXT,
      provider: "example",
      reason: "test:api-headers",
    });

    expect(createBroker).toHaveBeenCalledWith(expect.anything(), "example", {
      userTokenStore: expect.any(Object),
    });
    expect(broker.issue).toHaveBeenCalledWith({
      context: USER_CREDENTIAL_CONTEXT,
      reason: "test:api-headers",
    });
    expect(lease.provider).toBe("example");
  });

  it("skips domain-only providers in the generic credential router", async () => {
    const broker = {
      issue: vi.fn(async () => ({
        id: "lease-1",
        provider: "sentry",
        env: {},
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })),
    };
    const createBroker = await installPlugins(
      [
        {
          manifest: {
            name: "github",
            displayName: "GitHub",
            description: "GitHub",
            configKeys: [],
            domains: ["api.github.com"],
          },
        },
        {
          manifest: {
            name: "sentry",
            displayName: "Sentry",
            description: "Sentry",
            configKeys: [],
            credentials: {
              type: "oauth-bearer",
              domains: ["sentry.io"],
              authTokenEnv: "SENTRY_AUTH_TOKEN",
            },
          },
        },
      ],
      broker,
    );

    const { issueProviderCredentialLease } =
      await import("@/chat/capabilities/factory");
    const { getAppContext } = await import("@/app/context");

    await issueProviderCredentialLease(getAppContext(), {
      context: USER_CREDENTIAL_CONTEXT,
      provider: "sentry",
      reason: "test:oauth",
    });

    expect(createBroker).toHaveBeenCalledTimes(1);
    expect(createBroker).toHaveBeenCalledWith(expect.anything(), "sentry", {
      userTokenStore: expect.any(Object),
    });
  });
});
