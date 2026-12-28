import { describe, expect, it, vi } from "vitest";
import { issueProviderCredentialLease } from "@/chat/capabilities/factory";
import type { InlinePluginManifestDefinition } from "@/chat/plugins/types";
import { createTestAppContext } from "../../fixtures/app-context";

const USER_CREDENTIAL_CONTEXT = {
  actor: { type: "user" as const, userId: "U123" },
};

function installPlugins(
  inlineManifests: InlinePluginManifestDefinition[],
  broker: { issue: () => Promise<unknown> },
) {
  const app = createTestAppContext({
    pluginConfig: { inlineManifests },
  });
  const createBroker = vi
    .spyOn(app.catalog, "createBroker")
    .mockReturnValue(broker as ReturnType<typeof app.catalog.createBroker>);
  return { app, createBroker };
}

describe("capability factory", () => {
  it("uses normal plugin brokers for credential providers", async () => {
    const broker = {
      issue: vi.fn(async () => ({
        id: "lease-1",
        provider: "example",
        env: {},
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      })),
    };
    const { app, createBroker } = installPlugins(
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

    const lease = await issueProviderCredentialLease(app, {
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
});
