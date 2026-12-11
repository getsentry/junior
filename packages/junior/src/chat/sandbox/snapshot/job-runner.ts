/** Build Workspace snapshots in a background job. */
import type { AppContext } from "@/app/context-types";
import { credentialContextForActor } from "@/chat/credentials/context";
import { logInfo } from "@/chat/logging";
import { createPluginHookRunner } from "@/chat/plugins/hooks/runner";
import { ingestEvent } from "@/chat/events/ingest";
import { getTurnRequestDeadline } from "@/chat/runtime/request-deadline";
import { buildSandboxEgressNetworkPolicy } from "@/chat/sandbox/egress/policy";
import { createSandboxEgressCredentialToken } from "@/chat/sandbox/egress/session";
import * as profile from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { loadSnapshotsForProfile } from "@/chat/sandbox/snapshot/store";
import { isWorkspaceSnapshotNotReadyError } from "@/chat/sandbox/snapshot/not-ready-error";
import { resolveWorkspaceSnapshot } from "@/chat/sandbox/snapshot/workspace";
import type { SandboxSession } from "@/chat/sandbox/workspace";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { createVercelThreadWorkQueue } from "@/chat/task-execution/vercel-queue";
import { getWorkspace } from "@/workspaces/store";
import type { Workspace } from "@/workspaces/types";
import { workspaceSnapshotFinishedEvent } from "./events";
import {
  sendNextWorkspaceSnapshotJob,
  sendWorkspaceSnapshotJob,
  type WorkspaceSnapshotJobMessage,
} from "./job-queue";

const SNAPSHOT_BUILD_SYSTEM_ACTOR = {
  platform: "system",
  name: "workspace-snapshot",
} as const;

/** Leave time to send the next job before this request ends. */
const JOB_STOP_BUFFER_MS = 40_000;

async function publishFinishedEvent(
  app: Pick<
    AppContext,
    | "config"
    | "plugins"
    | "queue"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  input: Parameters<typeof workspaceSnapshotFinishedEvent>[0],
  queue: ThreadWorkQueue | undefined,
): Promise<void> {
  const event = workspaceSnapshotFinishedEvent(input);
  await ingestEvent(app, event, {
    queue: queue ?? createVercelThreadWorkQueue(app),
  });
}

function createSnapshotBuildHelpers(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "queue"
    | "sandboxProvider"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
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

/** Run a snapshot build and send another job if it needs more time. */
export async function processWorkspaceSnapshotJob(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "queue"
    | "sandboxProvider"
    | "slackBotTeamIds"
    | "slackUsers"
    | "sql"
    | "state"
    | "stores"
  >,
  message: WorkspaceSnapshotJobMessage,
  options: {
    signal?: AbortSignal;
    /** Main's queue, which the finished Event wakes. */
    queue?: ThreadWorkQueue | undefined;
  } = {},
): Promise<void> {
  const publish = (
    input: Parameters<typeof workspaceSnapshotFinishedEvent>[0],
  ) => publishFinishedEvent(app, input, options.queue);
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

/** Start a snapshot build when no ready snapshot exists. */
export async function ensureWorkspaceSnapshotBuild(
  app: Pick<
    AppContext,
    | "catalog"
    | "config"
    | "plugins"
    | "queue"
    | "sandboxProvider"
    | "sql"
    | "state"
  >,
  input: {
    workspace: Workspace;
    sendAgain?: boolean;
  },
): Promise<"ready" | "building"> {
  const value = profile.create(app, SANDBOX_RUNTIME, input.workspace);
  if (!value) {
    throw new Error(
      `Workspace ${input.workspace.name} has no snapshot profile`,
    );
  }
  const current = await loadSnapshotsForProfile(
    app.sql.db(),
    input.workspace.id,
    value.hash,
  );
  if (current.ready) return "ready";
  const message = {
    workspaceId: input.workspace.id,
    profileHash: value.hash,
  };
  if (input.sendAgain || current.build) {
    await sendNextWorkspaceSnapshotJob(app, message);
  } else {
    await sendWorkspaceSnapshotJob(app, message);
  }

  return "building";
}
