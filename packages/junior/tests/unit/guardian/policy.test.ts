import { describe, expect, it } from "vitest";
import { guardianPluginFacts } from "@/chat/guardian/policy";
import { credentialPlaceholders } from "@/chat/guardian/sandbox-facts";
import type { PluginManifest } from "@/chat/plugins/types";

const manifests: PluginManifest[] = [
  {
    name: "acme",
    displayName: "Acme",
    description: "Acme API",
    configKeys: [],
    reviewContext: "The Docs space is public.",
    // The token env var is also in command env, as in the Sentry plugin.
    commandEnv: { ACME_TOKEN: "host_managed_credential" },
    credentials: {
      type: "oauth-bearer",
      domains: ["api.acme.test", "uploads.acme.test"],
      authTokenEnv: "ACME_TOKEN",
    },
  },
  {
    name: "forge",
    displayName: "Forge",
    description: "Placeholders in command env",
    configKeys: [],
    domains: ["api.forge.test"],
    commandEnv: {
      FORGE_TOKEN: "ghp_host_managed_credential",
      FORGE_KEY: "host_managed_credential",
      FORGE_READ_ONLY: "1",
    },
  },
  {
    name: "plain",
    displayName: "Plain",
    description: "No credential",
    configKeys: [],
    domains: ["api.plain.test"],
    commandEnv: { PLAIN_READ_ONLY: "1" },
  },
  {
    name: "offline",
    displayName: "Offline",
    description: "Placeholder with no egress domains",
    configKeys: [],
    commandEnv: { OFFLINE_TOKEN: "host_managed_credential" },
  },
];

describe("Guardian credential placeholders", () => {
  it("states which domains get each plugin's Sandbox credential", () => {
    expect(guardianPluginFacts(manifests)).toEqual([
      { plugin: "acme", text: "The Docs space is public." },
      {
        plugin: "acme",
        text: expect.stringContaining(
          "`$ACME_TOKEN` in the Sandbox holds a placeholder. The runtime adds the real credential only to Sandbox requests to `api.acme.test`, `uploads.acme.test`",
        ),
      },
      {
        plugin: "forge",
        text: expect.stringContaining(
          "`$FORGE_KEY`, `$FORGE_TOKEN` in the Sandbox hold placeholders. The runtime adds the real credential only to Sandbox requests to `api.forge.test`",
        ),
      },
    ]);
  });

  it("gives the shell review the same placeholders", () => {
    expect(credentialPlaceholders(manifests)).toEqual([
      { env: "ACME_TOKEN", domains: ["api.acme.test", "uploads.acme.test"] },
      { env: "FORGE_KEY", domains: ["api.forge.test"] },
      { env: "FORGE_TOKEN", domains: ["api.forge.test"] },
    ]);
  });
});
