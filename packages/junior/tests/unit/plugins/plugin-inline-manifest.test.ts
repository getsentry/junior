import { describe, expect, it } from "vitest";
import { parseInlinePluginManifest } from "@/chat/plugins/manifest";
import type { PluginManifest } from "@/chat/plugins/types";

function parse(manifest: unknown): PluginManifest {
  return parseInlinePluginManifest(
    manifest as PluginManifest,
    "/plugins/inline",
  );
}

describe("inline plugin manifests", () => {
  it("rejects invalid values instead of dropping them before validation", () => {
    const cases: Array<[string, Record<string, unknown>, string]> = [
      [
        "config-keys",
        { configKeys: null },
        "Plugin bad-config-keys config-keys must be an array when provided",
      ],
      [
        "credentials",
        { credentials: null },
        "Plugin bad-credentials credentials must be an object when provided",
      ],
      ["mcp", { mcp: null }, "Plugin bad-mcp mcp must be an object"],
      ["oauth", { oauth: null }, "Plugin bad-oauth oauth must be an object"],
      [
        "target",
        { target: null },
        "Plugin bad-target target must be an object",
      ],
    ];

    for (const [name, patch, message] of cases) {
      expect(() =>
        parse({
          name: `bad-${name}`,
          displayName: `Bad ${name}`,
          description: "Bad inline manifest",
          ...patch,
        }),
      ).toThrow(message);
    }
  });

  it("lets the manifest parser report malformed inline tokens", () => {
    expect(() =>
      parse({
        name: "bad-target-token",
        displayName: "Bad Target Token",
        description: "Bad inline manifest",
        configKeys: ["repo"],
        target: {
          type: "repo",
          configKey: 123,
        },
      }),
    ).toThrow("Plugin bad-target-token target.config-key Invalid input");
  });

  it("keeps the audience of a bearer credential's domains", () => {
    const manifest = parse({
      name: "telemetry",
      displayName: "Telemetry",
      description: "Internal telemetry",
      credentials: {
        type: "oauth-bearer",
        domains: ["api.telemetry.example"],
        authTokenEnv: "TELEMETRY_TOKEN",
        audience: "internal",
      },
    });

    expect(manifest.credentials).toMatchObject({ audience: "internal" });
  });

  it("accepts camelCase command env exposure declarations", () => {
    const manifest = parse({
      name: "safe-env",
      displayName: "Safe Env",
      description: "Safe sandbox env",
      envVars: {
        EXAMPLE_SAFE_TOKEN: { exposeToCommandEnv: true },
      },
      commandEnv: {
        EXAMPLE_SAFE_TOKEN: "${EXAMPLE_SAFE_TOKEN}",
      },
    });

    expect(manifest.envVars).toEqual({
      EXAMPLE_SAFE_TOKEN: { exposeToCommandEnv: true },
    });
    expect(manifest.commandEnv).toEqual({
      EXAMPLE_SAFE_TOKEN: "${EXAMPLE_SAFE_TOKEN}",
    });
  });

  it("preserves wrapped MCP tool declarations", () => {
    const manifest = parse({
      name: "linear",
      displayName: "Linear",
      description: "Linear issue tracking",
      mcp: {
        transport: "http",
        url: "https://mcp.linear.app/mcp",
        wrappedTools: ["create_issue"],
      },
    });

    expect(manifest.mcp?.wrappedTools).toEqual(["create_issue"]);
  });

  it("preserves MCP bot auth declarations", () => {
    const auth = {
      issuer: "https://junior.example.test",
      keyId: "junior-1",
      privateKeyEnv: "LINEAR_MCP_PRIVATE_KEY",
    };
    const manifest = parse({
      name: "linear",
      displayName: "Linear",
      description: "Linear issue tracking",
      envVars: { LINEAR_MCP_PRIVATE_KEY: {} },
      mcp: {
        transport: "http",
        url: "https://mcp.linear.app/mcp",
        auth,
      },
    });

    expect(manifest.mcp?.auth).toEqual(auth);
  });
});
