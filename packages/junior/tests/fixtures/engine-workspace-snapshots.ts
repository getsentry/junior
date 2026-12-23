import { randomUUID } from "node:crypto";
import type { AppContext } from "@/app/context-types";
import { ingestEvent } from "@/chat/events/delivery/ingest";
import { SYSTEM_AUTHOR } from "@/chat/identities/trust";
import { processWorkspaceSnapshotJob } from "@/workspaces/snapshot-job-runner";
import * as snapshotProfile from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import {
  invalidateReadySnapshot,
  setWorkspaceSnapshot,
  setWorkspaceSnapshotBuild,
} from "@/chat/sandbox/snapshot/store";
import { getWorkspaceByName } from "@/chat/sandbox/workspaces/store";

export function engineWorkspaceSnapshots({ app }: { app: AppContext }) {
  const profileOf = async (name: string) => {
    const workspace = await getWorkspaceByName(app, app.sql.db(), name);
    if (!workspace) throw new Error(`No Workspace ${name}`);
    const value = snapshotProfile.create(app, SANDBOX_RUNTIME, workspace);
    if (!value) throw new Error(`Workspace ${name} has no snapshot profile`);
    return { workspaceId: workspace.id, profileHash: value.hash };
  };
  const snapshots = new Map<string, string>();
  return {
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
      await processWorkspaceSnapshotJob(app, profile, {
        publishEvent: (event) =>
          ingestEvent(app, event, { author: SYSTEM_AUTHOR }),
      });
    },
    snapshotLost: async (name: string) => {
      await invalidateReadySnapshot(app, {
        ...(await profileOf(name)),
        snapshotId: snapshots.get(name) ?? "",
      });
    },
  };
}
