import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { FUNCTION_TIMEOUT_BUFFER_SECONDS } from "@/config/function-duration";
import { runWithTurnRequestDeadline } from "@/chat/runtime/request-deadline";
import * as profile from "@/chat/sandbox/snapshot/profile";
import { getCachedSnapshot } from "@/chat/sandbox/snapshot/resolve";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import {
  loadSnapshotsForProfile,
  setWorkspaceSnapshotBuild,
} from "@/chat/sandbox/snapshot/store";
import { isWorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import { resolveWorkspaceSnapshot } from "@/chat/sandbox/snapshot/workspace";
import { createWorkspace } from "@/workspaces/store";
import { juniorSnapshots } from "@/db/schema";
import { useAppContext } from "../../../fixtures/app-context";
import { useDatabase } from "../../../fixtures/sql";
import { fakeVercelSandboxProvider } from "../../../fixtures/vercel-sandbox";

useDatabase();

const sandboxCreateMock = vi.fn();
const sandboxGetMock = vi.fn();

const testApp = useAppContext({
  sandboxProvider: fakeVercelSandboxProvider({
    create: sandboxCreateMock,
    get: sandboxGetMock,
  }),
});

const abortSignalTimeout = AbortSignal.timeout.bind(AbortSignal);

/** A created builder whose guest preparation command succeeds. */
function createdBuilder() {
  const session = {
    sessionId: "builder-session",
    createdAt: new Date(),
    runCommand: async () => ({
      exitCode: 0,
      stdout: async () => "",
      stderr: async () => "",
    }),
  };
  return { name: "builder", persistent: true, currentSession: () => session };
}

describe("Workspace snapshot completion", () => {
  beforeEach(() => {
    sandboxCreateMock.mockReset();
    sandboxGetMock.mockReset();
  });

  it("returns a completed snapshot before it stops for the request time limit", async () => {
    const workspace = await createWorkspace(testApp(), {
      name: `snapshot-cleanup-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const value = profile.create(testApp(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    const buildId = randomUUID();
    await setWorkspaceSnapshotBuild(
      testApp(),
      workspace.id,
      {
        id: buildId,
        status: "building",
        phase: "repositories_prepared",
        profileHash: value.hash,
        startedAt: new Date(),
        sandboxName: "snapshot-owner",
        commandId: "setup-command",
        error: null,
      },
      { insertIfMissing: true },
    );

    const builder = {
      delete: vi.fn(),
      // A slow command load must not use the command status poll time.
      getCommand: vi.fn(async () => {
        await new Promise((resolve) => setTimeout(resolve, 50));
        return {
          wait: vi.fn(async ({ signal }: { signal: AbortSignal }) => {
            signal.throwIfAborted();
            return { exitCode: 0 };
          }),
        };
      }),
      snapshot: vi.fn(async () => ({
        snapshotId: "snapshot-ready",
        sizeBytes: 4_194_304,
      })),
    };
    sandboxGetMock.mockResolvedValue(builder);

    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((delay) =>
        abortSignalTimeout(delay === 1_000 ? 20 : delay),
      );
    try {
      await expect(
        resolveWorkspaceSnapshot(testApp(), {
          workspace,
          runtime: SANDBOX_RUNTIME,
          shouldStop: () => true,
          applyNetworkPolicy: async () => {},
          removeCredentialRoute: false,
        }),
      ).resolves.toMatchObject({ snapshotId: "snapshot-ready" });
    } finally {
      timeoutSpy.mockRestore();
    }

    await expect(
      loadSnapshotsForProfile(testApp().sql.db(), workspace.id, value.hash),
    ).resolves.toMatchObject({
      build: null,
      ready: { id: "snapshot-ready", sizeBytes: 4_194_304 },
    });
    await expect(getCachedSnapshot(testApp(), value.hash)).resolves.toBeNull();
    await expect(
      testApp()
        .sql.db()
        .select({ sandboxName: juniorSnapshots.buildSandboxName })
        .from(juniorSnapshots)
        .where(eq(juniorSnapshots.id, buildId)),
    ).resolves.toEqual([{ sandboxName: "snapshot-owner" }]);
    expect(builder.delete).not.toHaveBeenCalled();
  });

  it("runs the setup script with no credential route and no credential env", async () => {
    const workspace = await createWorkspace(testApp(), {
      name: `snapshot-setup-credentials-${randomUUID()}`,
      setupScript: "printenv",
      repos: [],
    });
    const value = profile.create(testApp(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");
    await setWorkspaceSnapshotBuild(
      testApp(),
      workspace.id,
      {
        id: randomUUID(),
        status: "building",
        phase: "dependencies_installed",
        profileHash: value.hash,
        startedAt: new Date(),
        sandboxName: "setup-credentials-builder",
        commandId: null,
        error: null,
      },
      { insertIfMissing: true },
    );
    const steps: unknown[] = [];
    sandboxGetMock.mockImplementation(
      async ({ resume }: { resume: boolean }) => {
        expect(resume).toBe(true);
        return {
          currentSession: () => ({
            sessionId: "setup-credentials-session",
            createdAt: new Date(),
            update: vi.fn(async (params: unknown) => {
              steps.push({ update: params });
            }),
          }),
          runCommand: vi.fn(async (command: { env: object }) => {
            steps.push({ setupEnv: Object.keys(command.env).sort() });
            return { cmdId: "setup-command" };
          }),
        };
      },
    );

    // Each snapshot job does one step: the first prepares the repositories,
    // and the next starts the setup script.
    for (let job = 0; job < 2; job++) {
      await expect(
        resolveWorkspaceSnapshot(testApp(), {
          workspace,
          runtime: SANDBOX_RUNTIME,
          shouldStop: () => true,
          applyNetworkPolicy: async () => {
            steps.push("credential route added");
          },
          prepareRepositories: async () => {
            steps.push("repositories prepared");
          },
          // The snapshot job removes the credential route.
          removeCredentialRoute: true,
        }),
      ).rejects.toSatisfy(isWorkspaceSnapshotNotReadyError);
    }

    expect(steps).toEqual([
      "credential route added",
      "repositories prepared",
      { update: { networkPolicy: "allow-all" } },
      {
        setupEnv: [
          "JUNIOR_REPOS_ROOT",
          "JUNIOR_WORKSPACE_ROOT",
          "NODE_OPTIONS",
        ],
      },
    ]);
  });

  it("saves stdout and stderr when a setup command fails", async () => {
    const workspace = await createWorkspace(testApp(), {
      name: `snapshot-setup-failure-${randomUUID()}`,
      setupScript: "pnpm install --frozen-lockfile",
      repos: [],
    });
    const value = profile.create(testApp(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    const buildId = randomUUID();
    await setWorkspaceSnapshotBuild(
      testApp(),
      workspace.id,
      {
        id: buildId,
        status: "building",
        phase: "repositories_prepared",
        profileHash: value.hash,
        startedAt: new Date(),
        sandboxName: "failed-setup-owner",
        commandId: "failed-setup-command",
        error: null,
      },
      { insertIfMissing: true },
    );

    const builder = {
      delete: vi.fn(),
      getCommand: vi.fn(async () => ({
        wait: vi.fn(async () => ({
          exitCode: 1,
          stdout: vi.fn(async () => "ERR_WORKER_OUT_OF_MEMORY"),
          stderr: vi.fn(async () => "Lifecycle script failed"),
        })),
      })),
    };
    sandboxGetMock.mockResolvedValue(builder);

    await expect(
      resolveWorkspaceSnapshot(testApp(), {
        workspace,
        runtime: SANDBOX_RUNTIME,
        shouldStop: () => false,
        applyNetworkPolicy: async () => {},
        removeCredentialRoute: false,
      }),
    ).rejects.toThrow(
      "stdout:\nERR_WORKER_OUT_OF_MEMORY\n\nstderr:\nLifecycle script failed",
    );

    await expect(
      loadSnapshotsForProfile(testApp().sql.db(), workspace.id, value.hash),
    ).resolves.toMatchObject({
      build: {
        status: "failed",
        error: expect.stringContaining("ERR_WORKER_OUT_OF_MEMORY"),
      },
      ready: null,
    });
  });

  it("starts a rebuild when failed-builder deletion fails", async () => {
    const workspace = await createWorkspace(testApp(), {
      name: `snapshot-rebuild-${randomUUID()}`,
      setupScript: "printf ready",
      vcpus: 16,
      repos: [],
    });
    const value = profile.create(testApp(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    await setWorkspaceSnapshotBuild(
      testApp(),
      workspace.id,
      {
        id: randomUUID(),
        status: "failed",
        phase: "created",
        profileHash: value.hash,
        startedAt: new Date(),
        sandboxName: "failed-builder-cleanup-fails",
        commandId: null,
        error: "install failed",
      },
      { insertIfMissing: true },
    );
    sandboxGetMock.mockRejectedValue(new Error("Vercel cleanup failed"));
    sandboxCreateMock.mockResolvedValue(createdBuilder());
    await expect(
      resolveWorkspaceSnapshot(testApp(), {
        workspace,
        runtime: SANDBOX_RUNTIME,
        shouldStop: () => true,
        applyNetworkPolicy: async () => {},
        removeCredentialRoute: false,
      }),
    ).rejects.toSatisfy(isWorkspaceSnapshotNotReadyError);

    await expect(
      loadSnapshotsForProfile(testApp().sql.db(), workspace.id, value.hash),
    ).resolves.toMatchObject({
      build: { status: "building" },
      ready: null,
    });
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
    expect(sandboxCreateMock).toHaveBeenCalledWith(
      expect.objectContaining({ resources: { vcpus: 16 } }),
    );
  });

  it("marks a build failed when its named builder is missing", async () => {
    const workspace = await createWorkspace(testApp(), {
      name: `snapshot-missing-builder-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const value = profile.create(testApp(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    await setWorkspaceSnapshotBuild(
      testApp(),
      workspace.id,
      {
        id: randomUUID(),
        status: "building",
        phase: "created",
        profileHash: value.hash,
        startedAt: new Date(),
        sandboxName: "missing-builder",
        commandId: null,
        error: null,
      },
      { insertIfMissing: true },
    );
    const controller = new AbortController();
    sandboxGetMock.mockImplementation(async () => {
      controller.abort();
      throw new Error("status code 404");
    });

    await expect(
      resolveWorkspaceSnapshot(testApp(), {
        workspace,
        runtime: SANDBOX_RUNTIME,
        signal: controller.signal,
        shouldStop: () => false,
        applyNetworkPolicy: async () => {},
        removeCredentialRoute: false,
      }),
    ).rejects.toThrow("status code 404");

    await expect(
      loadSnapshotsForProfile(testApp().sql.db(), workspace.id, value.hash),
    ).resolves.toMatchObject({
      build: { status: "failed", error: "status code 404" },
      ready: null,
    });
  });

  it("keeps a build open when the Turn stops it", async () => {
    const workspace = await createWorkspace(testApp(), {
      name: `snapshot-cancelled-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const value = profile.create(testApp(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    await setWorkspaceSnapshotBuild(
      testApp(),
      workspace.id,
      {
        id: randomUUID(),
        status: "building",
        phase: "created",
        profileHash: value.hash,
        startedAt: new Date(),
        sandboxName: "cancelled-builder",
        commandId: null,
        error: null,
      },
      { insertIfMissing: true },
    );
    const stop = new AbortController();
    sandboxGetMock.mockImplementation(async () => {
      stop.abort(new DOMException("Turn cancelled", "AbortError"));
      throw stop.signal.reason;
    });

    await expect(
      resolveWorkspaceSnapshot(testApp(), {
        workspace,
        runtime: SANDBOX_RUNTIME,
        signal: stop.signal,
        shouldStop: () => false,
        applyNetworkPolicy: async () => {},
        removeCredentialRoute: false,
      }),
    ).rejects.toMatchObject({ name: "AbortError", message: "Turn cancelled" });

    await expect(
      loadSnapshotsForProfile(testApp().sql.db(), workspace.id, value.hash),
    ).resolves.toMatchObject({
      build: { status: "building", error: null },
      ready: null,
    });
  });

  it("marks a build failed when a preparation phase times out", async () => {
    const workspace = await createWorkspace(testApp(), {
      name: `snapshot-phase-timeout-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const value = profile.create(testApp(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    await setWorkspaceSnapshotBuild(
      testApp(),
      workspace.id,
      {
        id: randomUUID(),
        status: "building",
        phase: "created",
        profileHash: value.hash,
        startedAt: new Date(),
        sandboxName: "timed-out-builder",
        commandId: null,
        error: null,
      },
      { insertIfMissing: true },
    );
    await testApp().state.connect();

    const timeoutSpy = vi
      .spyOn(AbortSignal, "timeout")
      .mockImplementation((delay) =>
        abortSignalTimeout(delay === 10 * 60 * 1000 ? 50 : delay),
      );
    try {
      let commandStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        commandStarted = resolve;
      });
      const deleteBuilder = vi.fn();
      sandboxGetMock.mockImplementation(
        async ({ resume }: { resume: boolean }) => {
          if (!resume) return { delete: deleteBuilder };
          return {
            currentSession: () => ({
              sessionId: "timed-out-session",
              createdAt: new Date(),
              runCommand: vi.fn(
                async ({ signal }: { signal?: AbortSignal }) => {
                  commandStarted();
                  signal?.throwIfAborted();
                  return await new Promise((_, reject) => {
                    signal?.addEventListener(
                      "abort",
                      () => reject(signal.reason),
                      { once: true },
                    );
                  });
                },
              ),
            }),
          };
        },
      );

      const result = resolveWorkspaceSnapshot(testApp(), {
        workspace,
        runtime: SANDBOX_RUNTIME,
        shouldStop: () => false,
        applyNetworkPolicy: async () => {},
        removeCredentialRoute: false,
      });
      await started;

      await expect(result).rejects.toThrow(
        "Workspace snapshot build phase timed out after 10 minutes",
      );
      await expect(
        loadSnapshotsForProfile(testApp().sql.db(), workspace.id, value.hash),
      ).resolves.toMatchObject({
        build: {
          status: "failed",
          error: "Workspace snapshot build phase timed out after 10 minutes",
        },
        ready: null,
      });
      expect(deleteBuilder).toHaveBeenCalledTimes(1);
    } finally {
      timeoutSpy.mockRestore();
    }
  });

  it("does some work before it stops for the request time limit", async () => {
    const workspace = await createWorkspace(testApp(), {
      name: `snapshot-deadline-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const requestBudgetMs = Math.max(
      1,
      (testApp().config.functionMaxDurationSeconds -
        FUNCTION_TIMEOUT_BUFFER_SECONDS) *
        1_000,
    );
    const requestStartedAtMs = Date.now() - requestBudgetMs + 10_000;
    sandboxCreateMock.mockResolvedValue(createdBuilder());

    await expect(
      runWithTurnRequestDeadline(
        testApp(),
        () =>
          resolveWorkspaceSnapshot(testApp(), {
            workspace,
            runtime: SANDBOX_RUNTIME,
            shouldStop: () => false,
            applyNetworkPolicy: async () => {},
            removeCredentialRoute: false,
          }),
        requestStartedAtMs,
      ),
    ).rejects.toSatisfy(isWorkspaceSnapshotNotReadyError);
    expect(sandboxCreateMock).toHaveBeenCalledTimes(1);
  });

  it("attempts every builder cleanup after a provider failure", async () => {
    const attempted: string[] = [];
    sandboxGetMock.mockImplementation(async ({ name }: { name: string }) => ({
      delete: async () => {
        attempted.push(name);
        if (name === "builder-one") throw new Error("provider unavailable");
      },
    }));

    await expect(
      testApp().sandboxProvider.deleteWorkspaceSnapshotBuilders([
        "builder-one",
        "builder-two",
        "builder-three",
      ]),
    ).rejects.toThrow("provider unavailable");
    expect(attempted).toEqual(["builder-one", "builder-two", "builder-three"]);
  });
});
