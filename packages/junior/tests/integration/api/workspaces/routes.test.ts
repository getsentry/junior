import { getAppContext } from "@/app/context";
import { Hono } from "hono";
import { afterEach, describe, expect, it } from "vitest";
import { createJuniorApi, type JuniorApiVariables } from "@/api";
import {
  apiErrorSchema,
  deleteWorkspaceResponseSchema,
  workspaceListSchema,
  workspaceSchema,
} from "@/api/schema";
import { closeDb } from "@/chat/db";
import { resolveViewerUser } from "@/chat/plugins/viewer";
import {
  create as createSnapshotProfile,
  hash as workspaceProfileHash,
} from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { getStateAdapter } from "@/chat/state/adapter";
import {
  createWorkspace,
  getWorkspace,
  getWorkspaceByName,
  updateWorkspace,
} from "@/chat/workspaces/store";
import type { WorkspaceSnapshot } from "@/chat/workspaces/types";
import { juniorSnapshots } from "@/db/schema";
import { useConfig } from "../../../fixtures/config";

async function insertReadySnapshot(
  workspaceId: string,
  snapshot: WorkspaceSnapshot,
): Promise<void> {
  const now = new Date();
  await getAppContext().sql.db().insert(juniorSnapshots).values({
    id: snapshot.id,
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

function authenticatedApi(email = "person@example.com") {
  const app = new Hono<{ Variables: JuniorApiVariables }>();
  app.use("*", async (c, next) => {
    const viewer = await resolveViewerUser(getAppContext(), email);
    if (!viewer) {
      throw new Error(`missing viewer for ${email}`);
    }
    c.set("viewer", viewer);
    await next();
  });
  app.route("/", createJuniorApi({ app: getAppContext() }));
  return app;
}

describe("workspace admin API", () => {
  afterEach(async () => {
    await closeDb();
  });

  it("creates, lists, updates, and deletes Workspace recipes", async () => {
    useConfig({ sandbox: { vcpus: 4 } });
    const app = authenticatedApi();

    const createResponse = await app.request(
      "http://localhost/api/workspaces",
      {
        body: JSON.stringify({
          name: "Sentry",
          setupScript: "pnpm install",
          vcpus: 8,
          repos: [
            {
              provider: "github",
              repo: "getsentry/sentry",
            },
            {
              provider: "github",
              repo: "getsentry/getsentry",
            },
          ],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(createResponse.status).toBe(201);
    const created = workspaceSchema.parse(await createResponse.json());
    expect(created).toMatchObject({
      name: "sentry",
      setupScript: "pnpm install",
      vcpus: 8,
      repos: [
        {
          provider: "github",
          repo: "getsentry/getsentry",
          checkoutPath: "repos/getsentry",
        },
        {
          provider: "github",
          repo: "getsentry/sentry",
          checkoutPath: "repos/sentry",
        },
      ],
    });

    const listResponse = await app.request("http://localhost/api/workspaces");
    expect(listResponse.status).toBe(200);
    const listed = workspaceListSchema.parse(await listResponse.json());
    expect(listed.baselineSnapshot).toBeNull();
    expect(listed.defaultVcpus).toBe(4);
    expect(listed.workspaces.map((workspace) => workspace.id)).toContain(
      created.id,
    );

    const updateResponse = await app.request(
      `http://localhost/api/workspaces/${created.id}`,
      {
        body: JSON.stringify({
          name: "sentry-core",
          setupScript: "pnpm install --frozen-lockfile",
          repos: [
            {
              provider: "github",
              repo: "getsentry/sentry",
            },
          ],
        }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      },
    );
    expect(updateResponse.status).toBe(200);
    const updated = workspaceSchema.parse(await updateResponse.json());
    expect(updated).toMatchObject({
      id: created.id,
      name: "sentry-core",
      setupScript: "pnpm install --frozen-lockfile",
      vcpus: null,
      repos: [
        {
          provider: "github",
          repo: "getsentry/sentry",
          checkoutPath: "repos/sentry",
        },
      ],
    });

    const deleteResponse = await app.request(
      `http://localhost/api/workspaces/${created.id}`,
      { method: "DELETE" },
    );
    expect(deleteResponse.status).toBe(200);
    expect(
      deleteWorkspaceResponseSchema.parse(await deleteResponse.json()),
    ).toEqual({ deleted: true });

    const missing = await app.request(
      `http://localhost/api/workspaces/${created.id}`,
    );
    expect(missing.status).toBe(404);
    expect(apiErrorSchema.parse(await missing.json())).toEqual({
      error: "Workspace not found.",
    });
  });

  it("returns the baseline snapshot registry entry on the Workspace list", async () => {
    const app = authenticatedApi();
    const profile = createSnapshotProfile(getAppContext(), SANDBOX_RUNTIME);
    expect(profile).toBeTruthy();
    const state = getStateAdapter();
    await state.connect();
    await state.set(
      `junior:sandbox_snapshot_profile:v2:${profile!.hash}`,
      JSON.stringify({
        profileHash: profile!.hash,
        snapshotId: "snap_baseline",
        runtime: SANDBOX_RUNTIME,
        createdAtMs: Date.parse("2026-03-01T00:00:00.000Z"),
        dependencyCount: profile!.dependencyCount,
        buildDurationMs: 45_000,
      }),
      60_000,
    );

    const listResponse = await app.request("http://localhost/api/workspaces");
    expect(listResponse.status).toBe(200);
    expect(workspaceListSchema.parse(await listResponse.json())).toMatchObject({
      baselineSnapshot: {
        id: "snap_baseline",
        generatedAt: "2026-03-01T00:00:00.000Z",
        buildDurationMs: 45_000,
        dependencyCount: profile!.dependencyCount,
      },
    });
  });

  it("keeps Workspace list available when baseline registry read fails", async () => {
    const app = authenticatedApi();
    const created = await createWorkspace(getAppContext(), {
      name: "baseline-optional",
      repos: [{ provider: "github", repo: "getsentry/sentry" }],
    });
    const profile = createSnapshotProfile(getAppContext(), SANDBOX_RUNTIME);
    expect(profile).toBeTruthy();
    const state = getStateAdapter();
    await state.connect();
    // Corrupt cache value makes getCachedSnapshot throw.
    await state.set(
      `junior:sandbox_snapshot_profile:v2:${profile!.hash}`,
      "not-json",
      60_000,
    );

    const listResponse = await app.request("http://localhost/api/workspaces");
    expect(listResponse.status).toBe(200);
    const listed = workspaceListSchema.parse(await listResponse.json());
    expect(listed.baselineSnapshot).toBeNull();
    expect(listed.workspaces.map((workspace) => workspace.id)).toContain(
      created.id,
    );
  });

  it("returns SQL-backed snapshot metadata on Workspace detail", async () => {
    const app = authenticatedApi();
    const createResponse = await app.request(
      "http://localhost/api/workspaces",
      {
        body: JSON.stringify({
          name: "snapshot-duration",
          repos: [{ provider: "github", repo: "getsentry/sentry" }],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(createResponse.status).toBe(201);
    const created = workspaceSchema.parse(await createResponse.json());
    expect(created.snapshot).toBeNull();

    const workspace = await getWorkspace(
      getAppContext(),
      getAppContext().sql.db(),
      created.id,
    );
    expect(workspace).toBeDefined();
    const profileHash = workspaceProfileHash(
      getAppContext(),
      SANDBOX_RUNTIME,
      workspace,
    );
    expect(profileHash).toBeTruthy();

    await insertReadySnapshot(created.id, {
      id: "snap_duration",
      generatedAt: new Date("2026-03-01T00:00:00.000Z"),
      buildDurationMs: 12_345,
      sizeBytes: 2_097_152,
      profileHash: profileHash!,
    });

    const detailResponse = await app.request(
      `http://localhost/api/workspaces/${created.id}`,
    );
    expect(detailResponse.status).toBe(200);
    expect(workspaceSchema.parse(await detailResponse.json())).toMatchObject({
      id: created.id,
      snapshot: {
        id: "snap_duration",
        generatedAt: "2026-03-01T00:00:00.000Z",
        buildDurationMs: 12_345,
        sizeBytes: 2_097_152,
      },
    });
  });

  it("selects snapshot metadata for the current Workspace recipe", async () => {
    const app = authenticatedApi();
    const createResponse = await app.request(
      "http://localhost/api/workspaces",
      {
        body: JSON.stringify({
          name: "snapshot-stale",
          repos: [{ provider: "github", repo: "getsentry/sentry" }],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );
    expect(createResponse.status).toBe(201);
    const created = workspaceSchema.parse(await createResponse.json());
    const workspace = await getWorkspace(
      getAppContext(),
      getAppContext().sql.db(),
      created.id,
    );
    expect(workspace).toBeDefined();
    const profileHash = workspaceProfileHash(
      getAppContext(),
      SANDBOX_RUNTIME,
      workspace,
    );
    expect(profileHash).toBeTruthy();

    await insertReadySnapshot(created.id, {
      id: "snap_old",
      generatedAt: new Date("2026-03-01T00:00:00.000Z"),
      buildDurationMs: 9_000,
      sizeBytes: null,
      profileHash: profileHash!,
    });

    const renameResponse = await app.request(
      `http://localhost/api/workspaces/${created.id}`,
      {
        body: JSON.stringify({
          name: "snapshot-renamed",
          vcpus: 16,
          repos: [{ provider: "github", repo: "getsentry/sentry" }],
        }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      },
    );
    expect(renameResponse.status).toBe(200);
    const renamedDetail = await app.request(
      `http://localhost/api/workspaces/${created.id}`,
    );
    // A size change keeps the ready snapshot.
    expect(workspaceSchema.parse(await renamedDetail.json())).toMatchObject({
      name: "snapshot-renamed",
      vcpus: 16,
      snapshot: { id: "snap_old", buildDurationMs: 9_000, sizeBytes: null },
    });

    const updateResponse = await app.request(
      `http://localhost/api/workspaces/${created.id}`,
      {
        body: JSON.stringify({
          name: "snapshot-renamed",
          setupScript: "pnpm install",
          repos: [{ provider: "github", repo: "getsentry/sentry" }],
        }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      },
    );
    expect(updateResponse.status).toBe(200);
    const detailResponse = await app.request(
      `http://localhost/api/workspaces/${created.id}`,
    );
    expect(detailResponse.status).toBe(200);
    expect(workspaceSchema.parse(await detailResponse.json())).toMatchObject({
      id: created.id,
      snapshot: null,
    });

    const changedWorkspace = await getWorkspace(
      getAppContext(),
      getAppContext().sql.db(),
      created.id,
    );
    expect(changedWorkspace).toBeDefined();
    const changedProfileHash = workspaceProfileHash(
      getAppContext(),
      SANDBOX_RUNTIME,
      changedWorkspace,
    );
    expect(changedProfileHash).toBeTruthy();
    await insertReadySnapshot(created.id, {
      id: "snap_new",
      generatedAt: new Date("2026-03-02T00:00:00.000Z"),
      buildDurationMs: 10_000,
      sizeBytes: null,
      profileHash: changedProfileHash!,
    });

    const revertResponse = await app.request(
      `http://localhost/api/workspaces/${created.id}`,
      {
        body: JSON.stringify({
          name: "snapshot-renamed",
          repos: [{ provider: "github", repo: "getsentry/sentry" }],
        }),
        headers: { "content-type": "application/json" },
        method: "PUT",
      },
    );
    expect(revertResponse.status).toBe(200);
    const revertedDetail = await app.request(
      `http://localhost/api/workspaces/${created.id}`,
    );
    expect(workspaceSchema.parse(await revertedDetail.json())).toMatchObject({
      id: created.id,
      snapshot: null,
    });
  });

  it("rejects invalid recipes with the stable error contract", async () => {
    const response = await authenticatedApi().request(
      "http://localhost/api/workspaces",
      {
        body: JSON.stringify({
          name: "bad name",
          repos: [{ provider: "github", repo: "getsentry/sentry" }],
        }),
        headers: { "content-type": "application/json" },
        method: "POST",
      },
    );

    expect(response.status).toBe(400);
    expect(apiErrorSchema.parse(await response.json()).error).toMatch(
      /name must start with a letter/i,
    );
  });

  it("rolls back recipe writes when repository replacement fails", async () => {
    const executor = getAppContext().sql;
    const original = await createWorkspace(getAppContext(), {
      name: "original",
      setupScript: "pnpm install",
      repos: [
        {
          provider: "github",
          repo: "getsentry/junior",
        },
      ],
    });

    await executor.execute(`
CREATE OR REPLACE FUNCTION junior_test_reject_workspace_repo()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'reject workspace repo for rollback test';
END;
$$ LANGUAGE plpgsql
`);
    await executor.execute(`
CREATE TRIGGER junior_test_reject_workspace_repo
BEFORE INSERT ON junior_workspace_repos
FOR EACH ROW EXECUTE FUNCTION junior_test_reject_workspace_repo()
`);

    try {
      await expect(
        createWorkspace(getAppContext(), {
          name: "partial-create",
          repos: [
            {
              provider: "github",
              repo: "getsentry/sentry",
            },
          ],
        }),
      ).rejects.toThrow(/junior_workspace_repos/);
      expect(
        await getWorkspaceByName(
          getAppContext(),
          getAppContext().sql.db(),
          "partial-create",
        ),
      ).toBeUndefined();

      await expect(
        updateWorkspace(getAppContext(), original.id, {
          name: "partial-update",
          setupScript: "changed",
          repos: [
            {
              provider: "github",
              repo: "getsentry/sentry",
            },
          ],
        }),
      ).rejects.toThrow(/junior_workspace_repos/);
      expect(
        await getWorkspace(
          getAppContext(),
          getAppContext().sql.db(),
          original.id,
        ),
      ).toEqual(original);
    } finally {
      await executor.execute(
        "DROP TRIGGER IF EXISTS junior_test_reject_workspace_repo ON junior_workspace_repos",
      );
      await executor.execute(
        "DROP FUNCTION IF EXISTS junior_test_reject_workspace_repo()",
      );
    }
  });

  it("rejects duplicate names", async () => {
    const app = authenticatedApi();
    const body = {
      name: "shared",
      repos: [
        {
          provider: "github",
          repo: "getsentry/sentry",
        },
      ],
    };
    const first = await app.request("http://localhost/api/workspaces", {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(first.status).toBe(201);

    const second = await app.request("http://localhost/api/workspaces", {
      body: JSON.stringify(body),
      headers: { "content-type": "application/json" },
      method: "POST",
    });
    expect(second.status).toBe(400);
    expect(apiErrorSchema.parse(await second.json())).toEqual({
      error: "Workspace name already exists: shared",
    });
  });
});
