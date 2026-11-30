import { getAppContext } from "@/app/context";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { sandboxCreateMock, sandboxGetMock } = vi.hoisted(() => ({
  sandboxCreateMock: vi.fn(),
  sandboxGetMock: vi.fn(),
}));

vi.mock("@vercel/sandbox", () => ({
  FileSystem: class {},
  Sandbox: {
    create: sandboxCreateMock,
    get: sandboxGetMock,
  },
}));

import { closeDb } from "@/chat/db";
import { getChatConfig } from "@/chat/config";
import { FUNCTION_TIMEOUT_BUFFER_SECONDS } from "@/config/function-duration";
import { runWithTurnRequestDeadline } from "@/chat/runtime/request-deadline";
import { getSandboxProvider } from "@/chat/sandbox/provider";
import * as profile from "@/chat/sandbox/snapshot/profile";
import { getCachedSnapshot } from "@/chat/sandbox/snapshot/resolve";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import {
  loadSnapshotsForProfile,
  setWorkspaceSnapshotBuild,
} from "@/chat/sandbox/snapshot/store";
import { isWorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import { resolveWorkspaceSnapshot } from "@/chat/sandbox/snapshot/workspace";
import { disconnectStateAdapter, getStateAdapter } from "@/chat/state/adapter";
import { createWorkspace } from "@/chat/workspaces/store";
import { juniorSnapshots } from "@/db/schema";
import { useAppContext } from "../../../fixtures/app-context";
import { useDatabase } from "../../../fixtures/sql";

useDatabase();

useAppContext();

const abortSignalTimeout = AbortSignal.timeout.bind(AbortSignal);

describe("Workspace snapshot completion", () => {
  beforeEach(() => {
    sandboxCreateMock.mockReset();
    sandboxGetMock.mockReset();
  });

  afterEach(async () => {
    await disconnectStateAdapter();
    await closeDb();
  });

  it("returns a completed snapshot before it stops for the request time limit", async () => {
    const workspace = await createWorkspace(getAppContext(), {
      name: `snapshot-cleanup-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const value = profile.create(getAppContext(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    const buildId = randomUUID();
    await setWorkspaceSnapshotBuild(
      getAppContext(),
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
        resolveWorkspaceSnapshot(getAppContext(), {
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
      loadSnapshotsForProfile(
        getAppContext().sql.db(),
        workspace.id,
        value.hash,
      ),
    ).resolves.toMatchObject({
      build: null,
      ready: { id: "snapshot-ready", sizeBytes: 4_194_304 },
    });
    await expect(
      getCachedSnapshot(getAppContext(), value.hash),
    ).resolves.toBeNull();
    await expect(
      getAppContext()
        .sql.db()
        .select({ sandboxName: juniorSnapshots.buildSandboxName })
        .from(juniorSnapshots)
        .where(eq(juniorSnapshots.id, buildId)),
    ).resolves.toEqual([{ sandboxName: "snapshot-owner" }]);
    expect(builder.delete).not.toHaveBeenCalled();
  });

  it("saves stdout and stderr when a setup command fails", async () => {
    const workspace = await createWorkspace(getAppContext(), {
      name: `snapshot-setup-failure-${randomUUID()}`,
      setupScript: "pnpm install --frozen-lockfile",
      repos: [],
    });
    const value = profile.create(getAppContext(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    const buildId = randomUUID();
    await setWorkspaceSnapshotBuild(
      getAppContext(),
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
      resolveWorkspaceSnapshot(getAppContext(), {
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
      loadSnapshotsForProfile(
        getAppContext().sql.db(),
        workspace.id,
        value.hash,
      ),
    ).resolves.toMatchObject({
      build: {
        status: "failed",
        error: expect.stringContaining("ERR_WORKER_OUT_OF_MEMORY"),
      },
      ready: null,
    });
  });

  it("starts a rebuild when failed-builder deletion fails", async () => {
    const workspace = await createWorkspace(getAppContext(), {
      name: `snapshot-rebuild-${randomUUID()}`,
      setupScript: "printf ready",
      vcpus: 16,
      repos: [],
    });
    const value = profile.create(getAppContext(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    await setWorkspaceSnapshotBuild(
      getAppContext(),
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
    sandboxCreateMock.mockResolvedValue({});
    await expect(
      resolveWorkspaceSnapshot(getAppContext(), {
        workspace,
        runtime: SANDBOX_RUNTIME,
        shouldStop: () => true,
        applyNetworkPolicy: async () => {},
        removeCredentialRoute: false,
      }),
    ).rejects.toSatisfy(isWorkspaceSnapshotNotReadyError);

    await expect(
      loadSnapshotsForProfile(
        getAppContext().sql.db(),
        workspace.id,
        value.hash,
      ),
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
    const workspace = await createWorkspace(getAppContext(), {
      name: `snapshot-missing-builder-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const value = profile.create(getAppContext(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    await setWorkspaceSnapshotBuild(
      getAppContext(),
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
      resolveWorkspaceSnapshot(getAppContext(), {
        workspace,
        runtime: SANDBOX_RUNTIME,
        signal: controller.signal,
        shouldStop: () => false,
        applyNetworkPolicy: async () => {},
        removeCredentialRoute: false,
      }),
    ).rejects.toThrow("status code 404");

    await expect(
      loadSnapshotsForProfile(
        getAppContext().sql.db(),
        workspace.id,
        value.hash,
      ),
    ).resolves.toMatchObject({
      build: { status: "failed", error: "status code 404" },
      ready: null,
    });
  });

  it("keeps a build open when the Turn stops it", async () => {
    const workspace = await createWorkspace(getAppContext(), {
      name: `snapshot-cancelled-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const value = profile.create(getAppContext(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    await setWorkspaceSnapshotBuild(
      getAppContext(),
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
      resolveWorkspaceSnapshot(getAppContext(), {
        workspace,
        runtime: SANDBOX_RUNTIME,
        signal: stop.signal,
        shouldStop: () => false,
        applyNetworkPolicy: async () => {},
        removeCredentialRoute: false,
      }),
    ).rejects.toMatchObject({ name: "AbortError", message: "Turn cancelled" });

    await expect(
      loadSnapshotsForProfile(
        getAppContext().sql.db(),
        workspace.id,
        value.hash,
      ),
    ).resolves.toMatchObject({
      build: { status: "building", error: null },
      ready: null,
    });
  });

  it("marks a build failed when a preparation phase times out", async () => {
    const workspace = await createWorkspace(getAppContext(), {
      name: `snapshot-phase-timeout-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const value = profile.create(getAppContext(), SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error("Workspace snapshot profile is missing");

    await setWorkspaceSnapshotBuild(
      getAppContext(),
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
    await getStateAdapter().connect();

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

      const result = resolveWorkspaceSnapshot(getAppContext(), {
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
        loadSnapshotsForProfile(
          getAppContext().sql.db(),
          workspace.id,
          value.hash,
        ),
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
    const workspace = await createWorkspace(getAppContext(), {
      name: `snapshot-deadline-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const requestBudgetMs = Math.max(
      1,
      (getChatConfig().functionMaxDurationSeconds -
        FUNCTION_TIMEOUT_BUFFER_SECONDS) *
        1_000,
    );
    const requestStartedAtMs = Date.now() - requestBudgetMs + 10_000;

    await expect(
      runWithTurnRequestDeadline(
        () =>
          resolveWorkspaceSnapshot(getAppContext(), {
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
      getSandboxProvider(getAppContext()).deleteWorkspaceSnapshotBuilders([
        "builder-one",
        "builder-two",
        "builder-three",
      ]),
    ).rejects.toThrow("provider unavailable");
    expect(attempted).toEqual(["builder-one", "builder-two", "builder-three"]);
  });
});
