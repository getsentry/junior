import { readFileSync } from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { parsePluginManifest } from "@/chat/plugins/manifest";
import { createApiHeadersBroker } from "@/chat/plugins/auth/api-headers-broker";
import type { PluginManifest } from "@/chat/plugins/types";
import {
  createTestAppContext,
  useAppContext,
} from "../../fixtures/app-context";

const SYSTEM_CREDENTIAL_CONTEXT = {
  actor: { platform: "system" as const, name: "scheduler" },
};

const MANIFEST: PluginManifest = {
  name: "example",
  displayName: "Example",
  description: "Example API access",
  configKeys: [],
  domains: ["api.example.com"],
  apiHeaders: {
    Authorization: "${EXAMPLE_AUTH_HEADER}",
    "Content-Type": "text/plain",
  },
};

afterEach(() => {
  vi.restoreAllMocks();
});

const testApp = useAppContext({
  env: { EXAMPLE_AUTH_HEADER: "Basic abc123" },
});

describe("API headers broker", () => {
  it("resolves env-backed header values into header transforms", async () => {
    const broker = createApiHeadersBroker(testApp(), MANIFEST);
    const lease = await broker.issue({
      context: SYSTEM_CREDENTIAL_CONTEXT,
      reason: "test:api-headers",
    });

    expect(lease.provider).toBe("example");
    expect(lease.env).toEqual({});
    expect(lease.headerTransforms).toEqual([
      {
        domain: "api.example.com",
        headers: {
          Authorization: "Basic abc123",
          "Content-Type": "text/plain",
        },
      },
    ]);
  });

  it("sends the configured AI Gateway key for TTS and blocks a missing key", async () => {
    const manifestPath = path.resolve(
      process.cwd(),
      "../junior-tts/plugin.yaml",
    );
    const manifest = parsePluginManifest(
      readFileSync(manifestPath, "utf8"),
      path.dirname(manifestPath),
    );
    const broker = createApiHeadersBroker(
      createTestAppContext({
        env: { AI_GATEWAY_API_KEY: undefined },
        options: { aiGateway: { apiKey: "test-tts-key" } },
      }),
      manifest,
    );
    const lease = await broker.issue({
      context: SYSTEM_CREDENTIAL_CONTEXT,
      reason: "test:tts",
    });
    expect(lease.env).toEqual({});
    expect(manifest.commandEnv).toBeUndefined();
    expect(lease.headerTransforms).toEqual([
      {
        domain: "ai-gateway.vercel.sh",
        headers: { Authorization: "Bearer test-tts-key" },
      },
    ]);
    const unconfigured = createApiHeadersBroker(
      createTestAppContext({ env: { AI_GATEWAY_API_KEY: undefined } }),
      manifest,
    );
    await expect(
      unconfigured.issue({
        context: SYSTEM_CREDENTIAL_CONTEXT,
        reason: "test:missing-tts-key",
      }),
    ).rejects.toThrow(
      'Missing AI_GATEWAY_API_KEY for API header provider "tts"',
    );
  });

  it("includes plugin command env in issued leases", async () => {
    const broker = createApiHeadersBroker(testApp(), {
      ...MANIFEST,
      commandEnv: {
        EXAMPLE_API_KEY: "host_managed_credential",
      },
    });
    const lease = await broker.issue({
      context: SYSTEM_CREDENTIAL_CONTEXT,
      reason: "test:command-env",
    });

    expect(lease.env).toEqual({
      EXAMPLE_API_KEY: "host_managed_credential",
    });
  });

  it("throws when an env-backed header references a missing env var", async () => {
    const broker = createApiHeadersBroker(
      createTestAppContext({ env: { EXAMPLE_AUTH_HEADER: undefined } }),
      MANIFEST,
    );

    await expect(
      broker.issue({
        context: SYSTEM_CREDENTIAL_CONTEXT,
        reason: "test:missing-api-header-env",
      }),
    ).rejects.toThrow(
      'Missing EXAMPLE_AUTH_HEADER for API header provider "example"',
    );
  });
});
