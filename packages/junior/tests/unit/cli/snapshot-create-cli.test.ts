import { beforeEach, describe, expect, it, vi } from "vitest";

import { defineJuniorPlugin } from "@sentry/junior-plugin-api";
import {
  GLOBAL_RUNTIME_DEPENDENCIES,
  GLOBAL_RUNTIME_POSTINSTALL,
} from "@/chat/sandbox/runtime-dependencies";
import * as profile from "@/chat/sandbox/snapshot/profile";
import { setCachedSnapshot } from "@/chat/sandbox/snapshot/resolve";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { createSnapshot } from "@/cli/snapshot-create";
import {
  defineJuniorPlugins,
  pluginCatalogConfigFromPluginSet,
} from "@/plugins";
import {
  createTestAppContext,
  type TestAppContextInput,
} from "../../fixtures/app-context";
import { fakeVercelSandboxProvider } from "../../fixtures/vercel-sandbox";

const sandboxCreateMock = vi.fn();

// The Vercel Sandbox SDK is the edge. Snapshot resolution runs for real.
function sandboxApp(input: TestAppContextInput) {
  return createTestAppContext({
    ...input,
    sandboxProvider: fakeVercelSandboxProvider({
      create: sandboxCreateMock,
      get: vi.fn(),
    }),
  });
}

function buildSandbox(snapshotId: string) {
  const session = {
    sessionId: `sbx_${snapshotId}_session`,
    createdAt: new Date(),
    runCommand: vi.fn(async () => ({
      exitCode: 0,
      stdout: async () => "",
      stderr: async () => "",
    })),
    snapshot: vi.fn(async () => ({ snapshotId })),
    stop: vi.fn(async () => {}),
  };
  return {
    name: `sbx_${snapshotId}`,
    currentSession: () => session,
    ...session,
  };
}

const globalSystemPackages = GLOBAL_RUNTIME_DEPENDENCIES.flatMap((dependency) =>
  "package" in dependency ? [dependency.package] : [],
);

describe("snapshot create cli", () => {
  beforeEach(() => {
    sandboxCreateMock.mockReset();
  });

  it("builds the default runtime snapshot with the default timeout", async () => {
    sandboxCreateMock.mockResolvedValueOnce(buildSandbox("snap_built"));
    const logs: string[] = [];

    await createSnapshot(sandboxApp({}), (line) => logs.push(line));

    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
    expect(sandboxCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({
        runtime: SANDBOX_RUNTIME,
        timeout: 10 * 60 * 1000,
      }),
    );
    expect(logs).toContain("Loaded plugins (0): none");
    expect(logs).toContain(
      `Sandbox snapshot inputs: plugins=0 system_dependencies=${globalSystemPackages.length} npm_dependencies=0 postinstall_commands=${GLOBAL_RUNTIME_POSTINSTALL.length}`,
    );
    expect(logs).toContain("Resolving sandbox snapshot profile...");
    expect(logs).toContain("Building sandbox snapshot...");
    expect(logs.at(-1)).toContain("resolve_outcome=rebuilt");
    expect(logs.at(-1)).toContain("snapshot_id=snap_built");
  });

  it("logs plugin and dependency inputs before snapshot resolution", async () => {
    const pluginSet = defineJuniorPlugins([
      defineJuniorPlugin({
        manifest: {
          name: "agent-browser",
          displayName: "Agent Browser",
          description: "Browser automation",
          runtimeDependencies: [
            { type: "npm", package: "agent-browser", version: "latest" },
            { type: "system", package: "gtk3" },
          ],
          runtimePostinstall: [{ cmd: "agent-browser", args: ["install"] }],
        },
      }),
      defineJuniorPlugin({
        manifest: {
          name: "notion",
          displayName: "Notion",
          description: "Notion pages",
        },
      }),
    ]);
    sandboxCreateMock.mockResolvedValueOnce(buildSandbox("snap_plugins"));
    const logs: string[] = [];

    await createSnapshot(
      sandboxApp({
        pluginConfig: pluginCatalogConfigFromPluginSet(pluginSet),
      }),
      (line) => logs.push(line),
    );

    const systemPackages = [...globalSystemPackages, "gtk3"];
    expect(logs).toContain("Loaded plugins (2): agent-browser, notion");
    expect(logs).toContain(
      `Sandbox snapshot inputs: plugins=1 system_dependencies=${systemPackages.length} npm_dependencies=1 postinstall_commands=${GLOBAL_RUNTIME_POSTINSTALL.length + 1}`,
    );
    expect(logs).toContain("Snapshot plugins (1): agent-browser");
    expect(logs).toContain(
      `System dependencies (${systemPackages.length}): ${systemPackages.join(", ")}`,
    );
    expect(logs).toContain("NPM dependencies (1): agent-browser@latest");
    expect(logs.find((line) => line.startsWith("Runtime postinstall"))).toMatch(
      /, agent-browser install$/,
    );
  });

  it("logs cache hit metadata", async () => {
    const app = sandboxApp({});
    const current = profile.create(app, SANDBOX_RUNTIME)!;
    await setCachedSnapshot(app, {
      profileHash: current.hash,
      snapshotId: "snap_123",
      runtime: SANDBOX_RUNTIME,
      createdAtMs: Date.now(),
      dependencyCount: current.dependencyCount,
      buildDurationMs: 1,
    });
    const logs: string[] = [];

    await createSnapshot(app, (line) => logs.push(line));

    const summary = logs.at(-1);
    expect(summary).toContain("resolve_outcome=cache_hit");
    expect(summary).toContain("cache_hit=true");
    expect(summary).toContain(`dependency_count=${current.dependencyCount}`);
    expect(summary).toContain("state=memory");
    expect(summary).toContain(`profile_hash=${current.hash}`);
    expect(summary).toContain("snapshot_id=snap_123");
    expect(sandboxCreateMock).not.toHaveBeenCalled();
  });

  it("rethrows sandbox errors", async () => {
    sandboxCreateMock.mockRejectedValueOnce(new Error("OIDC missing"));

    await expect(createSnapshot(sandboxApp({}), () => {})).rejects.toThrow(
      "OIDC missing",
    );
  });
});
