import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import { logException } from "@/chat/logging";
import { getTurnRequestDeadline } from "@/chat/runtime/request-deadline";
import { isAbortError } from "@/chat/sandbox/errors";
import type { WorkspaceFinalize } from "@sentry/junior-plugin-api";
import {
  prepareWorkspaceRepositories,
  workspaceSetupFailureDetail,
  workspaceSnapshotSetupCommand,
} from "@/chat/sandbox/prepare-workspace";
import { getSandboxResources } from "@/chat/sandbox/resources";
import * as install from "@/chat/sandbox/snapshot/install";
import * as profile from "@/chat/sandbox/snapshot/profile";
import type { Snapshot } from "@/chat/sandbox/snapshot/resolve";
import {
  invalidateReadySnapshot,
  loadSnapshotsForProfile,
  setWorkspaceSnapshot,
  setWorkspaceSnapshotBuild,
} from "@/chat/sandbox/snapshot/store";
import { WorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import type {
  SandboxCommandInput,
  SandboxSession,
} from "@/chat/sandbox/workspace";
import { sleep } from "@/chat/sleep";
import { fenceLock, withLock } from "@/chat/state/locks";
import { getWorkspace } from "@/workspaces/store";
import type { Workspace, WorkspaceSnapshotBuild } from "@/workspaces/types";

export interface CreateWorkspaceSnapshotBuilderInput {
  name: string;
  runtime: string;
  timeoutMs: number;
  resources?: { vcpus: number };
  signal?: AbortSignal | undefined;
}

export interface WorkspaceSnapshotCommand {
  wait(options: { signal: AbortSignal }): Promise<{
    exitCode: number;
    stdout(options?: { signal?: AbortSignal | undefined }): Promise<string>;
    stderr(options?: { signal?: AbortSignal | undefined }): Promise<string>;
  }>;
}

export interface WorkspaceSnapshotBuilder {
  session(): SandboxSession;
  startDetachedCommand(input: SandboxCommandInput): Promise<string>;
  getCommand(
    commandId: string,
    options?: { signal?: AbortSignal | undefined },
  ): Promise<WorkspaceSnapshotCommand>;
  snapshot(options?: {
    signal?: AbortSignal | undefined;
  }): Promise<{ snapshotId: string; sizeBytes?: number }>;
}

const BUILD_TIMEOUT_MS = 60 * 60 * 1000;
const BUILD_TIMEOUT_ERROR = "Workspace snapshot build timed out after 1 hour";
const BUILD_LOCK_TTL_MS = 2 * 60 * 1000;
const BUILD_LOCK_PREFIX = "junior:workspace_snapshot_start";
const WAIT_POLL_MS = 5_000;
const TRANSIENT_API_RETRY_MS = 2_000;
const BUILD_COMMAND_TIMEOUT_MS = 10 * 60 * 1000;
const BUILD_COMMAND_TIMEOUT_ERROR =
  "Workspace snapshot build phase timed out after 10 minutes";
const COMMAND_STATUS_POLL_TIMEOUT_MS = 1_000;
const STOP_BUFFER_MS = 40_000;

function isCancelOrTransient(
  app: Pick<AppContext, "sandboxProvider">,
  error: unknown,
): boolean {
  return isAbortError(error) || app.sandboxProvider.errors.isTransient(error);
}

function buildLockKey(profileHash: string): string {
  return `${BUILD_LOCK_PREFIX}:${profileHash}`;
}

function builderName(): string {
  return `junior-ws-${randomUUID()}`;
}

async function snapshotFromSql(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  workspaceId: string,
  value: profile.Profile,
  staleSnapshotId?: string,
): Promise<Snapshot | null> {
  const { ready } = await loadSnapshotsForProfile(
    app.sql.db(),
    workspaceId,
    value.hash,
  );
  if (!ready) return null;
  if (
    ready.id === staleSnapshotId ||
    profile.isStale(app, value, ready.generatedAt.getTime())
  ) {
    const ownerName = await invalidateReadySnapshot(app, {
      workspaceId,
      profileHash: value.hash,
      snapshotId: ready.id,
    });
    try {
      await deleteBuilder(app, ownerName);
    } catch (error) {
      logException(error, "sandbox.workspace_snapshot.builder.delete_failed", {
        "app.workspace.id": workspaceId,
      });
    }
    return null;
  }
  return {
    snapshotId: ready.id,
    profileHash: ready.profileHash,
    dependencyCount: value.dependencyCount,
    cacheHit: true,
    resolveOutcome: "cache_hit",
    createdAtMs: ready.generatedAt.getTime(),
    buildDurationMs: ready.buildDurationMs,
  };
}

function activeBuild(
  build: WorkspaceSnapshotBuild | null,
): WorkspaceSnapshotBuild | null {
  if (!build || build.status !== "building" || !build.sandboxName) return null;
  return build;
}

async function deleteBuilder(
  app: Pick<AppContext, "sandboxProvider">,
  sandboxName: string | null | undefined,
): Promise<void> {
  if (!sandboxName) return;
  await app.sandboxProvider.deleteWorkspaceSnapshotBuilders([sandboxName]);
}

function workspaceDeletedError(workspace: Workspace): Error {
  return new Error(
    `Workspace ${workspace.name} was deleted while its snapshot was building`,
  );
}

function requireBuildWrite(
  written: boolean,
  workspace: Workspace,
): asserts written {
  if (!written) {
    throw new Error(
      `Workspace ${workspace.name} snapshot build lost SQL ownership`,
    );
  }
}

async function markFailed(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  workspace: Workspace,
  build: WorkspaceSnapshotBuild,
  error: unknown,
  beforeWrite: () => Promise<void>,
): Promise<void> {
  try {
    await beforeWrite();
    const written = await setWorkspaceSnapshotBuild(app, workspace.id, {
      ...build,
      status: "failed",
      error: error instanceof Error ? error.message : String(error),
    });
    requireBuildWrite(written, workspace);
  } catch (persistError) {
    logException(
      persistError,
      "sandbox.workspace_snapshot.failure_persist_failed",
      { "app.workspace.id": workspace.id },
    );
    return;
  }
  try {
    await deleteBuilder(app, build.sandboxName);
  } catch (cleanupError) {
    logException(
      cleanupError,
      "sandbox.workspace_snapshot.builder.delete_failed",
      { "app.workspace.id": workspace.id },
    );
  }
}

async function requireRemainingBuildTime(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  workspace: Workspace,
  build: WorkspaceSnapshotBuild,
  beforeWrite: () => Promise<void>,
): Promise<number> {
  const remainingMs = build.startedAt.getTime() + BUILD_TIMEOUT_MS - Date.now();
  if (remainingMs > 0) return remainingMs;

  await markFailed(app, workspace, build, BUILD_TIMEOUT_ERROR, beforeWrite);
  throw new Error(BUILD_TIMEOUT_ERROR);
}

async function finishBuild(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  workspace: Workspace,
  value: profile.Profile,
  signal: AbortSignal | undefined,
  beforeWrite: () => Promise<void>,
): Promise<Snapshot | null> {
  const { build: loaded } = await loadSnapshotsForProfile(
    app.sql.db(),
    workspace.id,
    value.hash,
  );
  const build = activeBuild(loaded);
  if (!build?.commandId || !build.sandboxName) return null;

  try {
    await requireRemainingBuildTime(app, workspace, build, beforeWrite);
    const builder = await app.sandboxProvider.getWorkspaceSnapshotBuilder(
      build.sandboxName,
      signal,
    );
    const command = await builder.getCommand(build.commandId, { signal });
    const pollSignal = AbortSignal.timeout(COMMAND_STATUS_POLL_TIMEOUT_MS);
    const waitSignal = signal
      ? AbortSignal.any([signal, pollSignal])
      : pollSignal;
    let finished: Awaited<ReturnType<typeof command.wait>>;
    try {
      finished = await command.wait({ signal: waitSignal });
    } catch (error) {
      if (pollSignal.aborted && !signal?.aborted) return null;
      throw error;
    }
    if (finished.exitCode !== 0) {
      const [stdout, stderr] = await Promise.all([
        finished.stdout({ signal }),
        finished.stderr({ signal }),
      ]);
      const detail = workspaceSetupFailureDetail({
        exitCode: finished.exitCode,
        stdout,
        stderr,
      });
      throw new Error(
        `Workspace ${workspace.name} snapshot setup failed: ${detail}`,
      );
    }

    await requireRemainingBuildTime(app, workspace, build, beforeWrite);
    const snapshot = await builder.snapshot({ signal });
    await requireRemainingBuildTime(app, workspace, build, beforeWrite);
    const createdAtMs = Date.now();
    const buildDurationMs = Math.max(
      0,
      createdAtMs - build.startedAt.getTime(),
    );
    const sizeBytes =
      typeof snapshot.sizeBytes === "number" &&
      Number.isFinite(snapshot.sizeBytes) &&
      snapshot.sizeBytes >= 0
        ? snapshot.sizeBytes
        : null;
    await beforeWrite();
    const result = await setWorkspaceSnapshot(
      app,
      workspace.id,
      {
        id: snapshot.snapshotId,
        generatedAt: new Date(createdAtMs),
        buildDurationMs,
        sizeBytes,
        profileHash: value.hash,
      },
      { buildId: build.id },
    );
    requireBuildWrite(result.written, workspace);
    try {
      await app.sandboxProvider.deleteWorkspaceSnapshotBuilders(
        result.replacedBuilderNames,
      );
    } catch (error) {
      logException(error, "sandbox.workspace_snapshot.builder.delete_failed", {
        "app.workspace.id": workspace.id,
        "app.sandbox.snapshot.builder_count":
          result.replacedBuilderNames.length,
      });
    }
    return {
      snapshotId: snapshot.snapshotId,
      profileHash: value.hash,
      dependencyCount: value.dependencyCount,
      cacheHit: false,
      resolveOutcome: "rebuilt",
      rebuildReason: "cache_miss",
      createdAtMs,
      buildDurationMs,
    };
  } catch (error) {
    if (error instanceof Error && error.message === BUILD_TIMEOUT_ERROR) {
      throw error;
    }
    if (isCancelOrTransient(app, error)) throw error;
    await markFailed(app, workspace, build, error, beforeWrite);
    throw error;
  }
}

async function startBuild(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  params: {
    workspace: Workspace;
    value: profile.Profile;
    runtime: string;
    signal?: AbortSignal | undefined;
    beforeWrite: () => Promise<void>;
  },
): Promise<void> {
  const { workspace, value, signal } = params;
  const resources = getSandboxResources(app, workspace);
  const name = builderName();
  const buildId = randomUUID();
  const startedAt = new Date();
  try {
    await app.sandboxProvider.createWorkspaceSnapshotBuilder({
      name,
      runtime: params.runtime,
      timeoutMs: BUILD_TIMEOUT_MS,
      signal,
      ...(resources ? { resources } : undefined),
    });
    await params.beforeWrite();
    const written = await setWorkspaceSnapshotBuild(
      app,
      workspace.id,
      {
        id: buildId,
        status: "building",
        phase: "created",
        profileHash: value.hash,
        startedAt,
        sandboxName: name,
        commandId: null,
        error: null,
      },
      { insertIfMissing: true, expectedRecipe: workspace },
    );
    if (!written) {
      try {
        await deleteBuilder(app, name);
      } catch (cleanupError) {
        logException(
          cleanupError,
          "sandbox.workspace_snapshot.builder.delete_failed",
          { "app.workspace.id": workspace.id },
        );
      }
      return;
    }
  } catch (error) {
    try {
      if (!isCancelOrTransient(app, error)) {
        try {
          await params.beforeWrite();
          await setWorkspaceSnapshotBuild(
            app,
            workspace.id,
            {
              id: buildId,
              status: "failed",
              phase: "created",
              profileHash: value.hash,
              startedAt,
              sandboxName: name,
              commandId: null,
              error: error instanceof Error ? error.message : String(error),
            },
            { insertIfMissing: true, expectedRecipe: workspace },
          );
        } catch {}
      }
    } finally {
      try {
        await deleteBuilder(app, name);
      } catch (cleanupError) {
        logException(
          cleanupError,
          "sandbox.workspace_snapshot.builder.delete_failed",
          { "app.workspace.id": workspace.id },
        );
      }
    }
    throw error;
  }
}

async function continueBuild(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  params: {
    workspace: Workspace;
    value: profile.Profile;
    signal?: AbortSignal | undefined;
    applyNetworkPolicy(sandbox: SandboxSession): Promise<unknown>;
    prepareRepositories?(
      sandbox: SandboxSession,
      workspace: Workspace,
      signal?: AbortSignal,
    ): Promise<WorkspaceFinalize | void>;
    removeCredentialRoute: boolean;
    beforeWrite: () => Promise<void>;
  },
): Promise<void> {
  const { build: loaded } = await loadSnapshotsForProfile(
    app.sql.db(),
    params.workspace.id,
    params.value.hash,
  );
  const build = activeBuild(loaded);
  if (!build?.sandboxName || build.commandId) return;

  const remainingMs = await requireRemainingBuildTime(
    app,
    params.workspace,
    build,
    params.beforeWrite,
  );
  const commandTimeoutMs = Math.min(remainingMs, BUILD_COMMAND_TIMEOUT_MS);
  const phaseTimeoutSignal = AbortSignal.timeout(commandTimeoutMs);
  const phaseSignal = params.signal
    ? AbortSignal.any([params.signal, phaseTimeoutSignal])
    : phaseTimeoutSignal;
  try {
    const builder = await app.sandboxProvider.getWorkspaceSnapshotBuilder(
      build.sandboxName,
      phaseSignal,
    );
    const session = builder.session();
    if (build.phase === "created") {
      await install.dependencies(
        session,
        params.value.dependencies,
        phaseSignal,
        commandTimeoutMs,
      );
      await install.postinstall(
        session,
        params.value.postinstall,
        phaseSignal,
        commandTimeoutMs,
      );
      await requireRemainingBuildTime(
        app,
        params.workspace,
        build,
        params.beforeWrite,
      );
      await params.beforeWrite();
      const written = await setWorkspaceSnapshotBuild(
        app,
        params.workspace.id,
        {
          ...build,
          phase: "dependencies_installed",
        },
      );
      requireBuildWrite(written, params.workspace);
      return;
    }

    if (build.phase === "dependencies_installed") {
      await prepareWorkspaceRepositories({
        sandbox: session,
        workspace: params.workspace,
        signal: phaseSignal,
        applyNetworkPolicy: params.applyNetworkPolicy,
        prepareRepositories: params.prepareRepositories,
        removeCredentialRoute: params.removeCredentialRoute,
      });
      await requireRemainingBuildTime(
        app,
        params.workspace,
        build,
        params.beforeWrite,
      );
      await params.beforeWrite();
      const written = await setWorkspaceSnapshotBuild(
        app,
        params.workspace.id,
        {
          ...build,
          phase: "repositories_prepared",
        },
      );
      requireBuildWrite(written, params.workspace);
      return;
    }

    await params.beforeWrite();
    const commandId = await builder.startDetachedCommand({
      ...workspaceSnapshotSetupCommand(params.workspace, build.id),
      timeoutMs: remainingMs,
      signal: phaseSignal,
    });
    await params.beforeWrite();
    const written = await setWorkspaceSnapshotBuild(app, params.workspace.id, {
      ...build,
      commandId,
      error: null,
    });
    requireBuildWrite(written, params.workspace);
  } catch (error) {
    if (phaseTimeoutSignal.aborted && !params.signal?.aborted) {
      const timeoutError = new Error(BUILD_COMMAND_TIMEOUT_ERROR, {
        cause: error,
      });
      await markFailed(
        app,
        params.workspace,
        build,
        timeoutError,
        params.beforeWrite,
      );
      throw timeoutError;
    }
    if (error instanceof Error && error.message === BUILD_TIMEOUT_ERROR) {
      throw error;
    }
    if (isCancelOrTransient(app, error)) throw error;
    await markFailed(app, params.workspace, build, error, params.beforeWrite);
    throw error;
  }
}

async function advanceWorkspaceSnapshot(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  params: {
    workspace: Workspace;
    runtime: string;
    staleSnapshotId?: string;
    signal?: AbortSignal | undefined;
    applyNetworkPolicy(sandbox: SandboxSession): Promise<unknown>;
    prepareRepositories?(
      sandbox: SandboxSession,
      workspace: Workspace,
      signal?: AbortSignal,
    ): Promise<WorkspaceFinalize | void>;
    removeCredentialRoute: boolean;
  },
): Promise<Snapshot | null> {
  const value = profile.create(app, params.runtime, params.workspace);
  if (!value) {
    throw new Error(
      `Workspace ${params.workspace.name} has no snapshot profile`,
    );
  }
  const sqlCached = await snapshotFromSql(
    app,
    params.workspace.id,
    value,
    params.staleSnapshotId,
  );
  if (sqlCached) return sqlCached;

  const state = app.state;
  await state.connect();
  const locked = await withLock(
    state,
    buildLockKey(value.hash),
    async (lock) => {
      const workspace = await getWorkspace(
        app,
        app.sql.db(),
        params.workspace.id,
      );
      if (!workspace) throw workspaceDeletedError(params.workspace);
      const lockedValue =
        profile.create(app, params.runtime, workspace) ?? value;
      if (lockedValue.hash !== value.hash) return null;
      const beforeWrite = async () => {
        await fenceLock(state, lock, BUILD_LOCK_TTL_MS);
      };

      const sqlInsideLock = await snapshotFromSql(
        app,
        workspace.id,
        lockedValue,
        params.staleSnapshotId,
      );
      if (sqlInsideLock) return sqlInsideLock;

      const finished = await finishBuild(
        app,
        workspace,
        lockedValue,
        params.signal,
        beforeWrite,
      );
      if (finished) return finished;

      const { build: loaded } = await loadSnapshotsForProfile(
        app.sql.db(),
        workspace.id,
        lockedValue.hash,
      );
      const build = activeBuild(loaded);
      if (build && !build.commandId) {
        await continueBuild(app, {
          ...params,
          workspace,
          value: lockedValue,
          beforeWrite,
        });
      } else if (!build) {
        if (loaded?.sandboxName) {
          try {
            await deleteBuilder(app, loaded.sandboxName);
          } catch (cleanupError) {
            logException(
              cleanupError,
              "sandbox.workspace_snapshot.builder.delete_failed",
              { "app.workspace.id": workspace.id },
            );
          }
        }
        await startBuild(app, {
          workspace,
          value: lockedValue,
          runtime: params.runtime,
          signal: params.signal,
          beforeWrite,
        });
      }
      return null;
    },
    { ttlMs: BUILD_LOCK_TTL_MS, keepAlive: true },
  );

  return locked.acquired ? (locked.value ?? null) : null;
}

function shouldStopForTimeLimit(shouldStop?: () => boolean): boolean {
  if (shouldStop?.()) return true;

  const deadlineAtMs = getTurnRequestDeadline()?.deadlineAtMs;
  return (
    deadlineAtMs !== undefined && Date.now() >= deadlineAtMs - STOP_BUFFER_MS
  );
}

export async function requireReadyWorkspaceSnapshot(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  params: {
    workspace: Workspace;
    runtime: string;
    staleSnapshotId?: string;
  },
): Promise<Snapshot> {
  const value = profile.create(app, params.runtime, params.workspace);
  if (!value) {
    throw new Error(
      `Workspace ${params.workspace.name} has no snapshot profile`,
    );
  }
  const snapshot = await snapshotFromSql(
    app,
    params.workspace.id,
    value,
    params.staleSnapshotId,
  );
  if (!snapshot)
    throw new WorkspaceSnapshotNotReadyError(params.workspace.name);
  return snapshot;
}

export async function resolveWorkspaceSnapshot(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  params: {
    workspace: Workspace;
    runtime: string;
    staleSnapshotId?: string;
    signal?: AbortSignal | undefined;
    shouldStop?: () => boolean;
    applyNetworkPolicy(sandbox: SandboxSession): Promise<unknown>;
    prepareRepositories?(
      sandbox: SandboxSession,
      workspace: Workspace,
      signal?: AbortSignal,
    ): Promise<WorkspaceFinalize | void>;
    removeCredentialRoute: boolean;
  },
): Promise<Snapshot> {
  let advanced = false;
  /* oxlint-disable no-await-in-loop -- Advance the snapshot one step at a time until it is ready. */
  for (;;) {
    params.signal?.throwIfAborted();
    const workspace = await getWorkspace(
      app,
      app.sql.db(),
      params.workspace.id,
    );
    if (!workspace) throw workspaceDeletedError(params.workspace);
    const current = { ...params, workspace };
    if (advanced && shouldStopForTimeLimit(current.shouldStop)) {
      throw new WorkspaceSnapshotNotReadyError(workspace.name);
    }

    let snapshot: Snapshot | null;
    try {
      snapshot = await advanceWorkspaceSnapshot(app, current);
    } catch (error) {
      if (!app.sandboxProvider.errors.isTransient(error)) throw error;
      advanced = true;
      if (shouldStopForTimeLimit(current.shouldStop)) {
        throw new WorkspaceSnapshotNotReadyError(workspace.name);
      }
      await sleep(TRANSIENT_API_RETRY_MS, params.signal);
      continue;
    }
    advanced = true;
    if (snapshot) return snapshot;
    if (shouldStopForTimeLimit(current.shouldStop)) {
      throw new WorkspaceSnapshotNotReadyError(workspace.name);
    }
    await sleep(WAIT_POLL_MS, params.signal);
  }
  /* oxlint-enable no-await-in-loop */
}
