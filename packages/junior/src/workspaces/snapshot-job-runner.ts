import type { BaseContext } from "@/base-context";
import type { ThreadsContext } from "@/threads/context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { ObjectCardsContext } from "@/chat/object-cards/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import type { CoreHooksContext } from "@/chat/plugin-hooks/core-registration";
import { credentialContextForActor } from "@/chat/credentials/context";
import { logInfo } from "@/chat/logging";
import { createPluginHookRunner } from "@/chat/plugin-hooks/runner";
import { getTurnRequestDeadline } from "@/chat/queue/request-deadline";
import { buildSandboxEgressNetworkPolicy } from "@/chat/egress/policy";
import { createSandboxEgressCredentialToken } from "@/chat/egress/session";
import * as profile from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { loadSnapshotsForProfile } from "@/chat/sandbox/snapshot/store";
import { isWorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import { resolveWorkspaceSnapshot } from "@/chat/sandbox/snapshot/workspace";
import type { SandboxSession } from "@/chat/sandbox/workspace";
import { getWorkspace } from "@/chat/sandbox/workspaces/store";
import type { Workspace } from "@/chat/sandbox/workspaces/types";
import { workspaceSnapshotFinishedEvent } from "@/chat/events/workspace-snapshot";
import {
  sendNextWorkspaceSnapshotJob,
  type WorkspaceSnapshotJobMessage,
} from "@/chat/sandbox/snapshot/job-queue";

const SNAPSHOT_BUILD_SYSTEM_ACTOR = {
  platform: "system",
  name: "workspace-snapshot",
} as const;

const JOB_STOP_BUFFER_MS = 40_000;

function createSnapshotBuildHelpers(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "pluginServices" | "catalog" | "plugins"> &
    ObjectCardsContext &
    SandboxContext &
    CoreHooksContext,
) {
  const credentials = credentialContextForActor(SNAPSHOT_BUILD_SYSTEM_ACTOR);
  const pluginHooks = createPluginHookRunner(app);
  const applyNetworkPolicy = async (sandbox: SandboxSession) => {
    const networkPolicy = buildSandboxEgressNetworkPolicy(app, {
      credentialToken: createSandboxEgressCredentialToken(app, {
        credentials,
        egressId: sandbox.sessionId,
        ttlMs: 60 * 60 * 1000,
      }),
    });
    await sandbox.update({ networkPolicy });
    return networkPolicy;
  };
  const prepareRepositories = async (
    sandbox: SandboxSession,
    target: Workspace,
    signal?: AbortSignal,
  ) => await pluginHooks.prepareWorkspace(sandbox, target.repos, signal);
  return { applyNetworkPolicy, prepareRepositories };
}

function shouldStopJob(): boolean {
  const deadlineAtMs = getTurnRequestDeadline()?.deadlineAtMs;
  return (
    deadlineAtMs !== undefined &&
    Date.now() >= deadlineAtMs - JOB_STOP_BUFFER_MS
  );
}

export async function processWorkspaceSnapshotJob(
  app: Pick<BaseContext, "config" | "queue" | "sql" | "state"> &
    Pick<ThreadsContext, "stores"> &
    Pick<PluginsContext, "pluginServices" | "catalog" | "plugins"> &
    ObjectCardsContext &
    SandboxContext &
    CoreHooksContext,
  message: WorkspaceSnapshotJobMessage,
  options: {
    publishEvent: (
      event: ReturnType<typeof workspaceSnapshotFinishedEvent>,
    ) => Promise<unknown>;
    signal?: AbortSignal;
  },
): Promise<void> {
  const publish = (
    input: Parameters<typeof workspaceSnapshotFinishedEvent>[0],
  ) => options.publishEvent(workspaceSnapshotFinishedEvent(input));
  const workspace = await getWorkspace(app, app.sql.db(), message.workspaceId);
  if (!workspace) {
    logInfo("workspace.snapshot.job.workspace_missing", {
      "app.workspace.id": message.workspaceId,
    });
    await publish({
      workspaceId: message.workspaceId,
      resultId: message.profileHash,
      status: "failed",
    });
    return;
  }
  const value = profile.create(app, SANDBOX_RUNTIME, workspace);
  if (!value || value.hash !== message.profileHash) {
    logInfo("workspace.snapshot.job.profile_mismatch", {
      "app.workspace.id": workspace.id,
      "app.workspace.snapshot.profile_hash": message.profileHash,
    });
    return;
  }

  const before = await loadSnapshotsForProfile(
    app.sql.db(),
    workspace.id,
    value.hash,
  );
  if (before.ready) {
    await publish({
      workspaceId: workspace.id,
      resultId: before.ready.id,
      status: "ready",
    });
    return;
  }
  const { applyNetworkPolicy, prepareRepositories } =
    createSnapshotBuildHelpers(app);

  try {
    await resolveWorkspaceSnapshot(app, {
      workspace,
      runtime: SANDBOX_RUNTIME,
      signal: options.signal,
      shouldStop: shouldStopJob,
      applyNetworkPolicy,
      prepareRepositories,
      removeCredentialRoute: true,
    });
  } catch (error) {
    if (isWorkspaceSnapshotNotReadyError(error)) {
      await sendNextWorkspaceSnapshotJob(app, message);
      return;
    }
    const afterFailure = await loadSnapshotsForProfile(
      app.sql.db(),
      workspace.id,
      value.hash,
    );
    if (afterFailure.build?.status === "failed") {
      await publish({
        workspaceId: workspace.id,
        resultId: afterFailure.build.id,
        status: "failed",
        error: afterFailure.build.error,
      });
      return;
    }
    throw error;
  }

  const after = await loadSnapshotsForProfile(
    app.sql.db(),
    workspace.id,
    value.hash,
  );
  if (after.ready) {
    await publish({
      workspaceId: workspace.id,
      resultId: after.ready.id,
      status: "ready",
    });
    return;
  }
  if (after.build?.status === "failed") {
    await publish({
      workspaceId: workspace.id,
      resultId: after.build.id,
      status: "failed",
      error: after.build.error,
    });
    return;
  }

  await sendNextWorkspaceSnapshotJob(app, message);
}
