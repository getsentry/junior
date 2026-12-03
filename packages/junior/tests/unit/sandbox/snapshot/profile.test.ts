import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  GLOBAL_RUNTIME_DEPENDENCIES,
  GLOBAL_RUNTIME_POSTINSTALL,
} from "@/chat/sandbox/runtime-dependencies";
import { create, isStale } from "@/chat/sandbox/snapshot/profile";
import {
  installPluginRuntime,
  pluginRuntime,
} from "../../../fixtures/plugin-runtime";
import { useConfig } from "../../../fixtures/config";
import { useAppContext } from "../../../fixtures/app-context";

describe("snapshot dependency profile", () => {
  const testApp = useAppContext({
    ...pluginRuntime({}),
    env: {
      SANDBOX_SNAPSHOT_REBUILD_EPOCH: undefined,
      SANDBOX_SNAPSHOT_FLOATING_MAX_AGE_MS: undefined,
    },
  });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-10T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("expires floating npm selectors but keeps exact versions reusable", () => {
    const floatingApp = installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "floating", version: "latest" },
      ],
    });
    const floating = create(floatingApp, "node22");
    expect(floating).not.toBeNull();
    expect(
      isStale(
        floatingApp,
        floating!,
        new Date("2026-03-01T00:00:00.000Z").getTime(),
      ),
    ).toBe(true);

    const exactApp = installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "exact", version: "1.2.3" },
      ],
    });
    const exact = create(exactApp, "node22");
    expect(exact).not.toBeNull();
    expect(
      isStale(exactApp, exact!, new Date("2025-03-01T00:00:00.000Z").getTime()),
    ).toBe(false);
  });

  it("includes pinned global postinstall without making the profile floating", () => {
    const profile = create(testApp(), "node22");
    expect(profile?.dependencies).toEqual(GLOBAL_RUNTIME_DEPENDENCIES);
    expect(profile?.postinstall).toEqual(GLOBAL_RUNTIME_POSTINSTALL);
    expect(profile?.floating).toBe(false);
  });

  it("treats plugin postinstall profiles as floating", () => {
    const app = installPluginRuntime({
      runtimePostinstall: [{ cmd: "agent-browser", args: ["install"] }],
    });
    const profile = create(app, "node22");
    expect(profile?.floating).toBe(true);
  });

  it("includes Workspace contents in the profile hash", () => {
    const workspace = {
      id: "workspace-1",
      name: "sentry",
      setupScript: "pnpm install",
      vcpus: null,
      snapshot: null,
      repos: [
        {
          provider: "github",
          repo: "getsentry/sentry",
        },
      ],
    };

    const first = create(testApp(), "node22", workspace);
    const changedSetup = create(testApp(), "node22", {
      ...workspace,
      setupScript: "pnpm install --frozen-lockfile",
      snapshot: null,
    });
    const changedRepo = create(testApp(), "node22", {
      ...workspace,
      repos: [{ ...workspace.repos[0]!, repo: "getsentry/junior" }],
    });

    expect(first?.hash).not.toBe(changedSetup?.hash);
    expect(first?.hash).not.toBe(changedRepo?.hash);
    expect(first?.floating).toBe(true);
  });

  it("normalizes repository order when hashing workspace profiles", () => {
    const repos = [
      {
        provider: "github",
        repo: "getsentry/sentry",
      },
      {
        provider: "github",
        repo: "getsentry/relay",
      },
    ];
    const first = create(testApp(), "node22", {
      id: "workspace-1",
      name: "sentry",
      setupScript: "",
      vcpus: null,
      snapshot: null,
      repos,
    });
    const reordered = create(testApp(), "node22", {
      id: "workspace-1",
      name: "sentry",
      setupScript: "",
      vcpus: null,
      snapshot: null,
      repos: [...repos].reverse(),
    });

    expect(first?.hash).toBe(reordered?.hash);
  });

  it("keeps workspace profile hashes stable without localeCompare", () => {
    // Code-point order differs from some locales for mixed case / symbols.
    const reposA = [
      {
        provider: "github",
        repo: "getsentry/Zulu",
      },
      {
        provider: "github",
        repo: "getsentry/alpha",
      },
    ];
    const reposB = [...reposA].reverse();
    const first = create(testApp(), "node22", {
      id: "workspace-1",
      name: "sentry",
      setupScript: "pnpm install",
      vcpus: null,
      snapshot: null,
      repos: reposA,
    });
    const second = create(testApp(), "node22", {
      id: "workspace-1",
      name: "sentry",
      setupScript: "pnpm install",
      vcpus: null,
      snapshot: null,
      repos: reposB,
    });
    expect(first?.hash).toBe(second?.hash);
  });

  it("installs dependencies in the complete Workspace profile", () => {
    const firstApp = installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "1.2.3" },
      ],
    });
    const workspace = {
      id: "workspace-1",
      name: "sentry",
      setupScript: "",
      vcpus: null,
      snapshot: null,
      repos: [],
    };
    const first = create(firstApp, "node22", workspace);

    const changedApp = installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "2.0.0" },
      ],
    });
    const changed = create(changedApp, "node22", workspace);

    expect(first?.dependencies).toEqual([
      ...GLOBAL_RUNTIME_DEPENDENCIES,
      { type: "npm", package: "example", version: "1.2.3" },
    ]);
    expect(first?.hash).not.toBe(changed?.hash);
  });

  it("changes the hash when the rebuild epoch changes", () => {
    const builtApp = installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "1.2.3" },
      ],
    });
    const epochA = useConfig(builtApp, {
      sandbox: { snapshot: { rebuildEpoch: "epoch-a" } },
    });
    const first = create(epochA, "node22");
    const epochB = useConfig(epochA, {
      sandbox: { snapshot: { rebuildEpoch: "epoch-b" } },
    });
    const second = create(epochB, "node22");

    expect(first?.hash).not.toBe(second?.hash);
  });

  it("omits workspace from base profile hashes when unset", async () => {
    const { createHash } = await import("node:crypto");
    const app = installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "1.2.3" },
      ],
    });

    const profile = create(app, "node22");
    const expected = createHash("sha256")
      .update(
        JSON.stringify({
          version: 1,
          runtime: "node22",
          rebuildEpoch: "",
          dependencies: [
            ...GLOBAL_RUNTIME_DEPENDENCIES,
            { type: "npm", package: "example", version: "1.2.3" },
          ],
          postinstall: GLOBAL_RUNTIME_POSTINSTALL,
        }),
      )
      .digest("hex");

    expect(profile?.hash).toBe(expected);
    expect(profile?.hash).not.toBe(
      createHash("sha256")
        .update(
          JSON.stringify({
            version: 1,
            runtime: "node22",
            rebuildEpoch: "",
            dependencies: [
              ...GLOBAL_RUNTIME_DEPENDENCIES,
              { type: "npm", package: "example", version: "1.2.3" },
            ],
            postinstall: GLOBAL_RUNTIME_POSTINSTALL,
            workspace: null,
          }),
        )
        .digest("hex"),
    );
  });

  it("rejects conflicting npm versions", () => {
    const app = installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "1.2.3" },
        { type: "npm", package: "example", version: "2.0.0" },
      ],
    });

    expect(() => create(app, "node22")).toThrow(
      "Conflicting runtime dependency versions for example: 1.2.3 and 2.0.0",
    );
  });

  it("deduplicates identical dependencies", () => {
    const app = installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "1.2.3" },
        { type: "npm", package: "example", version: "1.2.3" },
      ],
    });

    expect(create(app, "node22")?.dependencies).toEqual([
      ...GLOBAL_RUNTIME_DEPENDENCIES,
      { type: "npm", package: "example", version: "1.2.3" },
    ]);
  });
});
