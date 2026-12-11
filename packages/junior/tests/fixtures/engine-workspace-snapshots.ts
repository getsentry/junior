// The engine fixture's Workspace snapshots. The local sandbox provider builds
// none, so a test saves a ready build for the snapshot job that
// `switchWorkspace` sent, and the job then reports it, as when a real build
// ends.
import { randomUUID } from "node:crypto";
import type { AppContext } from "@/app/context-types";
import type { ThreadWorkQueue } from "@/chat/task-execution/queue";
import { processWorkspaceSnapshotJob } from "@/chat/sandbox/snapshot/job-runner";
import * as snapshotProfile from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import {
  invalidateReadySnapshot,
  setWorkspaceSnapshot,
  setWorkspaceSnapshotBuild,
} from "@/chat/sandbox/snapshot/store";
import { getWorkspaceByName } from "@/workspaces/store";

/** The Workspace snapshot helpers of an engine fixture's deployed app. */
export function engineWorkspaceSnapshots({
  app,
  queue,
}: {
  app: AppContext;
  /** Main's queue, which the snapshot job's Event wakes. */
  queue: () => ThreadWorkQueue | undefined;
}) {
  const profileOf = async (name: string) => {
    const workspace = await getWorkspaceByName(app, app.sql.db(), name);
    if (!workspace) throw new Error(`No Workspace ${name}`);
    const value = snapshotProfile.create(app, SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error(`Workspace ${name} has no snapshot profile`);
    return { workspaceId: workspace.id, profileHash: value.hash };
  };
  // The latest ready snapshot of each Workspace, by name.
  const snapshots = new Map<string, string>();
  return {
    /**
     * A snapshot build of Workspace `name` ends ready, and the snapshot job
     * publishes its ready Event.
     */
    snapshotBuilt: async (name: string) => {
      const profile = await profileOf(name);
      const buildId = randomUUID();
      await setWorkspaceSnapshotBuild(
        app,
        profile.workspaceId,
        {
          id: buildId,
          status: "building",
          phase: "created",
          profileHash: profile.profileHash,
          startedAt: new Date(),
          sandboxName: `local-builder-${buildId}`,
          commandId: null,
          error: null,
        },
        { insertIfMissing: true },
      );
      const snapshotId = `local-snapshot-${buildId}`;
      await setWorkspaceSnapshot(
        app,
        profile.workspaceId,
        {
          id: snapshotId,
          generatedAt: new Date(),
          buildDurationMs: 0,
          sizeBytes: null,
          profileHash: profile.profileHash,
        },
        { buildId },
      );
      snapshots.set(name, snapshotId);
      await processWorkspaceSnapshotJob(app, profile, { queue: queue() });
    },
    /** The provider lost the ready snapshot of Workspace `name`. */
    snapshotLost: async (name: string) => {
      await invalidateReadySnapshot(app, {
        ...(await profileOf(name)),
        snapshotId: snapshots.get(name) ?? "",
      });
    },
  };
}
