import { getAppContext } from "@/app/context";
import { randomUUID } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import { closeDb } from "@/chat/db";
import {
  clearWorkspaceSnapshots,
  invalidateReadySnapshot,
  loadSnapshotsForProfile,
  setWorkspaceSnapshot,
  setWorkspaceSnapshotBuild,
} from "@/chat/sandbox/snapshot/store";
import {
  createWorkspace,
  deleteWorkspace,
  updateWorkspace,
} from "@/chat/workspaces/store";
import type {
  WorkspaceSnapshot,
  WorkspaceSnapshotBuild,
} from "@/chat/workspaces/types";
import { juniorSnapshots } from "@/db/schema";

async function insertReadySnapshot(
  workspaceId: string,
  snapshot: WorkspaceSnapshot,
): Promise<void> {
  const now = new Date();
  await getAppContext().sql.db().insert(juniorSnapshots).values({
    id: randomUUID(),
    workspaceId,
    profileHash: snapshot.profileHash,
    status: "ready",
    snapshotId: snapshot.id,
    buildDurationMs: snapshot.buildDurationMs,
    sizeBytes: snapshot.sizeBytes,
    generatedAt: snapshot.generatedAt,
    createdAt: now,
    updatedAt: now,
  });
}

describe("Workspace snapshot store", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("keeps one active build and updates only its immutable row", async () => {
    const workspace = await createWorkspace(getAppContext(), {
      name: `snapshot-store-${randomUUID()}`,
      setupScript: "printf ready",
      repos: [],
    });
    const build: WorkspaceSnapshotBuild = {
      id: randomUUID(),
      status: "building",
      phase: "created",
      profileHash: "profile-one",
      startedAt: new Date(),
      sandboxName: "builder-one",
      commandId: null,
      error: null,
    };

    await expect(
      setWorkspaceSnapshotBuild(getAppContext(), workspace.id, build, {
        insertIfMissing: true,
      }),
    ).resolves.toBe(true);
    await expect(
      setWorkspaceSnapshotBuild(
        getAppContext(),
        workspace.id,
        {
          ...build,
          id: randomUUID(),
          sandboxName: "builder-two",
        },
        { insertIfMissing: true },
      ),
    ).resolves.toBe(false);
    const failedBuildId = randomUUID();
    await expect(
      setWorkspaceSnapshotBuild(
        getAppContext(),
        workspace.id,
        {
          ...build,
          id: failedBuildId,
          status: "failed",
          sandboxName: "failed-builder",
          error: "failed",
        },
        { insertIfMissing: true },
      ),
    ).resolves.toBe(true);
    await expect(
      loadSnapshotsForProfile(
        getAppContext().sql.db(),
        workspace.id,
        build.profileHash,
      ),
    ).resolves.toMatchObject({ build: { id: build.id, status: "building" } });
    await insertReadySnapshot(workspace.id, {
      id: "snapshot-independent",
      generatedAt: new Date(),
      buildDurationMs: 50,
      sizeBytes: null,
      profileHash: build.profileHash,
    });
    await expect(
      loadSnapshotsForProfile(
        getAppContext().sql.db(),
        workspace.id,
        build.profileHash,
      ),
    ).resolves.toMatchObject({
      build: { id: build.id, status: "building" },
      ready: { id: "snapshot-independent" },
    });
    await expect(
      setWorkspaceSnapshot(
        getAppContext(),
        workspace.id,
        {
          id: "snapshot-wrong-owner",
          generatedAt: new Date(),
          buildDurationMs: 100,
          sizeBytes: null,
          profileHash: build.profileHash,
        },
        { buildId: randomUUID() },
      ),
    ).resolves.toEqual({ written: false, replacedBuilderNames: [] });
    await expect(
      setWorkspaceSnapshot(
        getAppContext(),
        workspace.id,
        {
          id: "snapshot-failed-owner",
          generatedAt: new Date(),
          buildDurationMs: 100,
          sizeBytes: null,
          profileHash: build.profileHash,
        },
        { buildId: failedBuildId },
      ),
    ).resolves.toEqual({ written: false, replacedBuilderNames: [] });
    await expect(
      setWorkspaceSnapshot(
        getAppContext(),
        workspace.id,
        {
          id: "snapshot-one",
          generatedAt: new Date(),
          buildDurationMs: 100,
          sizeBytes: 1_048_576,
          profileHash: build.profileHash,
        },
        { buildId: build.id },
      ),
    ).resolves.toEqual({
      written: true,
      replacedBuilderNames: ["failed-builder"],
    });

    const state = await loadSnapshotsForProfile(
      getAppContext().sql.db(),
      workspace.id,
      build.profileHash,
    );
    expect(state.build).toBeNull();
    expect(state.ready).toMatchObject({
      id: "snapshot-one",
      sizeBytes: 1_048_576,
    });
    const nextBuild = {
      ...build,
      id: randomUUID(),
      sandboxName: "builder-two",
    };
    await expect(
      setWorkspaceSnapshotBuild(getAppContext(), workspace.id, nextBuild, {
        insertIfMissing: true,
      }),
    ).resolves.toBe(true);
    await expect(
      setWorkspaceSnapshot(
        getAppContext(),
        workspace.id,
        {
          id: "snapshot-two",
          generatedAt: new Date(),
          buildDurationMs: 200,
          sizeBytes: null,
          profileHash: build.profileHash,
        },
        { buildId: nextBuild.id },
      ),
    ).resolves.toEqual({
      written: true,
      replacedBuilderNames: ["builder-one"],
    });
    await expect(
      invalidateReadySnapshot(getAppContext(), {
        workspaceId: workspace.id,
        profileHash: build.profileHash,
        snapshotId: "snapshot-two",
      }),
    ).resolves.toBe("builder-two");

    const finalBuild = {
      ...build,
      id: randomUUID(),
      sandboxName: "builder-three",
    };
    await expect(
      setWorkspaceSnapshotBuild(getAppContext(), workspace.id, finalBuild, {
        insertIfMissing: true,
      }),
    ).resolves.toBe(true);
    await expect(
      setWorkspaceSnapshot(
        getAppContext(),
        workspace.id,
        {
          id: "snapshot-three",
          generatedAt: new Date(),
          buildDurationMs: 300,
          sizeBytes: null,
          profileHash: build.profileHash,
        },
        { buildId: finalBuild.id },
      ),
    ).resolves.toEqual({ written: true, replacedBuilderNames: [] });
    await expect(
      clearWorkspaceSnapshots(getAppContext().sql.db(), workspace.id),
    ).resolves.toEqual(["builder-three"]);
    await expect(
      loadSnapshotsForProfile(
        getAppContext().sql.db(),
        workspace.id,
        build.profileHash,
      ),
    ).resolves.toEqual({ build: null, ready: null });

    const previousRecipe = {
      setupScript: workspace.setupScript,
      repos: workspace.repos,
    };
    await updateWorkspace(getAppContext(), workspace.id, {
      name: workspace.name,
      setupScript: "printf changed",
      repos: [],
    });
    await expect(
      setWorkspaceSnapshotBuild(
        getAppContext(),
        workspace.id,
        { ...finalBuild, id: randomUUID(), sandboxName: "stale-builder" },
        { insertIfMissing: true, expectedRecipe: previousRecipe },
      ),
    ).resolves.toBe(false);

    await expect(deleteWorkspace(getAppContext(), workspace.id)).resolves.toBe(
      true,
    );
    await expect(
      setWorkspaceSnapshotBuild(
        getAppContext(),
        workspace.id,
        { ...finalBuild, id: randomUUID(), sandboxName: "deleted-builder" },
        { insertIfMissing: true },
      ),
    ).resolves.toBe(false);
  });
});
