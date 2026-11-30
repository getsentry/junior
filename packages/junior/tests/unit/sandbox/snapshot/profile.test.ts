import { getAppContext } from "@/app/context";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { globalPostinstall } = vi.hoisted(() => ({
  globalPostinstall: [] as Array<{ cmd: string; args?: string[] }>,
}));

vi.mock("@/chat/sandbox/runtime-dependencies", () => ({
  GLOBAL_RUNTIME_DEPENDENCIES: [],
  GLOBAL_RUNTIME_POSTINSTALL: globalPostinstall,
}));

import { create, isStale } from "@/chat/sandbox/snapshot/profile";
import { installPluginRuntime } from "../../../fixtures/plugin-runtime";
import { useConfig } from "../../../fixtures/config";

describe("snapshot dependency profile", () => {
  beforeEach(() => {
    installPluginRuntime({});
    globalPostinstall.length = 0;
    useConfig(
      getAppContext(),
      {},
      {
        SANDBOX_SNAPSHOT_REBUILD_EPOCH: undefined,
        SANDBOX_SNAPSHOT_FLOATING_MAX_AGE_MS: undefined,
      },
    );
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-03-10T00:00:00.000Z"));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("expires floating npm selectors but keeps exact versions reusable", () => {
    installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "floating", version: "latest" },
      ],
    });
    const floating = create(getAppContext(), "node22");
    expect(floating).not.toBeNull();
    expect(
      isStale(
        getAppContext(),
        floating!,
        new Date("2026-03-01T00:00:00.000Z").getTime(),
      ),
    ).toBe(true);

    installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "exact", version: "1.2.3" },
      ],
    });
    const exact = create(getAppContext(), "node22");
    expect(exact).not.toBeNull();
    expect(
      isStale(
        getAppContext(),
        exact!,
        new Date("2025-03-01T00:00:00.000Z").getTime(),
      ),
    ).toBe(false);
  });

  it("includes pinned global postinstall without making the profile floating", () => {
    globalPostinstall.push({ cmd: "install", args: ["docker-compose"] });

    const profile = create(getAppContext(), "node22");
    expect(profile?.postinstall).toEqual([
      { cmd: "install", args: ["docker-compose"] },
    ]);
    expect(profile?.floating).toBe(false);
  });

  it("treats plugin postinstall profiles as floating", () => {
    installPluginRuntime({
      runtimePostinstall: [{ cmd: "agent-browser", args: ["install"] }],
    });
    const profile = create(getAppContext(), "node22");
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

    const first = create(getAppContext(), "node22", workspace);
    const changedSetup = create(getAppContext(), "node22", {
      ...workspace,
      setupScript: "pnpm install --frozen-lockfile",
      snapshot: null,
    });
    const changedRepo = create(getAppContext(), "node22", {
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
    const first = create(getAppContext(), "node22", {
      id: "workspace-1",
      name: "sentry",
      setupScript: "",
      vcpus: null,
      snapshot: null,
      repos,
    });
    const reordered = create(getAppContext(), "node22", {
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
    const first = create(getAppContext(), "node22", {
      id: "workspace-1",
      name: "sentry",
      setupScript: "pnpm install",
      vcpus: null,
      snapshot: null,
      repos: reposA,
    });
    const second = create(getAppContext(), "node22", {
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
    installPluginRuntime({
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
    const first = create(getAppContext(), "node22", workspace);

    installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "2.0.0" },
      ],
    });
    const changed = create(getAppContext(), "node22", workspace);

    expect(first?.dependencies).toEqual([
      { type: "npm", package: "example", version: "1.2.3" },
    ]);
    expect(first?.hash).not.toBe(changed?.hash);
  });

  it("changes the hash when the rebuild epoch changes", () => {
    installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "1.2.3" },
      ],
    });
    useConfig(getAppContext(), {
      sandbox: { snapshot: { rebuildEpoch: "epoch-a" } },
    });
    const first = create(getAppContext(), "node22");
    useConfig(getAppContext(), {
      sandbox: { snapshot: { rebuildEpoch: "epoch-b" } },
    });
    const second = create(getAppContext(), "node22");

    expect(first?.hash).not.toBe(second?.hash);
  });

  it("omits workspace from base profile hashes when unset", async () => {
    const { createHash } = await import("node:crypto");
    installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "1.2.3" },
      ],
    });

    const profile = create(getAppContext(), "node22");
    const expected = createHash("sha256")
      .update(
        JSON.stringify({
          version: 1,
          runtime: "node22",
          rebuildEpoch: "",
          dependencies: [{ type: "npm", package: "example", version: "1.2.3" }],
          postinstall: [],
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
              { type: "npm", package: "example", version: "1.2.3" },
            ],
            postinstall: [],
            workspace: null,
          }),
        )
        .digest("hex"),
    );
  });

  it("rejects conflicting npm versions", () => {
    installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "1.2.3" },
        { type: "npm", package: "example", version: "2.0.0" },
      ],
    });

    expect(() => create(getAppContext(), "node22")).toThrow(
      "Conflicting runtime dependency versions for example: 1.2.3 and 2.0.0",
    );
  });

  it("deduplicates identical dependencies", () => {
    installPluginRuntime({
      runtimeDependencies: [
        { type: "npm", package: "example", version: "1.2.3" },
        { type: "npm", package: "example", version: "1.2.3" },
      ],
    });

    expect(create(getAppContext(), "node22")?.dependencies).toEqual([
      { type: "npm", package: "example", version: "1.2.3" },
    ]);
  });
});
