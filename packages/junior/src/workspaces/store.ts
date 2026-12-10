import type { AppContext } from "@/app/context-types";
import { randomUUID } from "node:crypto";
import { and, asc, eq, sql } from "drizzle-orm";
import { logException } from "@/chat/logging";
import { hash as workspaceProfileHash } from "@/chat/sandbox/snapshot/profile";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import {
  clearWorkspaceSnapshots,
  loadSnapshotsForProfile,
} from "@/chat/sandbox/snapshot/store";
import type { JuniorDatabase } from "@/db/db";
import { isPostgresErrorCode } from "@/db/postgres-error";
import { juniorWorkspaceRepos, juniorWorkspaces } from "@/db/schema";
import type { Workspace, WorkspaceSnapshot } from "./types";
import {
  normalizeWorkspaceRecipe,
  WorkspaceValidationError,
  type WorkspaceRecipeInput,
} from "./validation";

// Postgres `unique_violation`: another Workspace already has the name.
const UNIQUE_VIOLATION = "23505";

function workspaceFromRows(
  row: typeof juniorWorkspaces.$inferSelect,
  repos: Array<typeof juniorWorkspaceRepos.$inferSelect>,
  snapshot: WorkspaceSnapshot | null,
): Workspace {
  return {
    id: row.id,
    name: row.name,
    setupScript: row.setupScript,
    vcpus: row.vcpus,
    repos: repos.map((repo) => ({
      provider: repo.provider,
      repo: repo.repo,
    })),
    snapshot,
  };
}

async function workspaceWithSnapshot(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  db: JuniorDatabase,
  row: typeof juniorWorkspaces.$inferSelect,
  repos: Array<typeof juniorWorkspaceRepos.$inferSelect>,
): Promise<Workspace> {
  const workspace = workspaceFromRows(row, repos, null);
  const profileHash = workspaceProfileHash(app, SANDBOX_RUNTIME, workspace);
  if (!profileHash) return workspace;
  const snapshots = await loadSnapshotsForProfile(
    db,
    workspace.id,
    profileHash,
  );
  return { ...workspace, snapshot: snapshots.ready };
}

async function loadWorkspaceRepos(
  db: JuniorDatabase,
  workspaceId: string,
): Promise<Array<typeof juniorWorkspaceRepos.$inferSelect>> {
  return await db
    .select()
    .from(juniorWorkspaceRepos)
    .where(eq(juniorWorkspaceRepos.workspaceId, workspaceId))
    .orderBy(
      asc(juniorWorkspaceRepos.provider),
      asc(juniorWorkspaceRepos.repo),
    );
}

async function replaceWorkspaceRepos(
  db: JuniorDatabase,
  workspaceId: string,
  repos: WorkspaceRecipeInput["repos"],
): Promise<void> {
  await db
    .delete(juniorWorkspaceRepos)
    .where(eq(juniorWorkspaceRepos.workspaceId, workspaceId));
  if (repos.length === 0) return;
  await db.insert(juniorWorkspaceRepos).values(
    repos.map((repo) => ({
      workspaceId,
      provider: repo.provider,
      repo: repo.repo,
    })),
  );
}

function sameWorkspaceRepos(
  current: Workspace["repos"],
  next: WorkspaceRecipeInput["repos"],
): boolean {
  if (current.length !== next.length) return false;
  const identity = (repo: Workspace["repos"][number]) =>
    `${repo.provider}:${repo.repo.toLowerCase()}`;
  const currentIds = current.map(identity).sort();
  const nextIds = next.map(identity).sort();
  return currentIds.every((value, index) => value === nextIds[index]);
}

async function cleanupSnapshotBuilders(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  workspaceId: string,
  names: string[],
): Promise<void> {
  if (names.length === 0) return;
  try {
    await app.sandboxProvider.deleteWorkspaceSnapshotBuilders(names);
  } catch (error) {
    logException(error, "sandbox.workspace_snapshot.builder.delete_failed", {
      "app.workspace.id": workspaceId,
      "app.sandbox.snapshot.builder_count": names.length,
    });
  }
}

/** List Workspace recipes by stable name. */
export async function listWorkspaces(db: JuniorDatabase): Promise<Workspace[]> {
  const [workspaces, repos] = await Promise.all([
    db.select().from(juniorWorkspaces).orderBy(asc(juniorWorkspaces.name)),
    db
      .select()
      .from(juniorWorkspaceRepos)
      .orderBy(
        asc(juniorWorkspaceRepos.workspaceId),
        asc(juniorWorkspaceRepos.provider),
        asc(juniorWorkspaceRepos.repo),
      ),
  ]);
  return workspaces.map((workspace) =>
    workspaceFromRows(
      workspace,
      repos.filter((repo) => repo.workspaceId === workspace.id),
      null,
    ),
  );
}

/** Find Workspace names that include one provider repository. */
export async function listWorkspaceNamesByRepository(
  db: JuniorDatabase,
  input: { provider: string; repo: string },
): Promise<string[]> {
  const workspaces = await listWorkspacesByRepository(db, input);
  return workspaces.map((workspace) => workspace.name);
}

/** Find the Workspaces, by id and name, that include one provider repository. */
export async function listWorkspacesByRepository(
  db: JuniorDatabase,
  input: { provider: string; repo: string },
): Promise<Array<{ id: string; name: string }>> {
  const provider = input.provider.trim().toLowerCase();
  const repo = input.repo.trim();
  return await db
    .select({ id: juniorWorkspaces.id, name: juniorWorkspaces.name })
    .from(juniorWorkspaceRepos)
    .innerJoin(
      juniorWorkspaces,
      eq(juniorWorkspaces.id, juniorWorkspaceRepos.workspaceId),
    )
    .where(
      and(
        eq(juniorWorkspaceRepos.provider, provider),
        // Recipes store the provided repo casing; identity is case-insensitive.
        sql`lower(${juniorWorkspaceRepos.repo}) = lower(${repo})`,
      ),
    )
    .orderBy(asc(juniorWorkspaces.name));
}

/** Resolve one Workspace recipe by name. */
export async function getWorkspaceByName(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  db: JuniorDatabase,
  name: string,
): Promise<Workspace | undefined> {
  const rows = await db
    .select()
    .from(juniorWorkspaces)
    .where(eq(juniorWorkspaces.name, name))
    .limit(1);
  const workspace = rows[0];
  if (!workspace) return undefined;
  return await workspaceWithSnapshot(
    app,
    db,
    workspace,
    await loadWorkspaceRepos(db, workspace.id),
  );
}

/** Resolve one Workspace recipe by id. */
export async function getWorkspace(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  db: JuniorDatabase,
  id: string,
): Promise<Workspace | undefined> {
  const rows = await db
    .select()
    .from(juniorWorkspaces)
    .where(eq(juniorWorkspaces.id, id))
    .limit(1);
  const workspace = rows[0];
  if (!workspace) return undefined;
  return await workspaceWithSnapshot(
    app,
    db,
    workspace,
    await loadWorkspaceRepos(db, workspace.id),
  );
}

/** Create one install-wide Workspace recipe. */
export async function createWorkspace(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  input: {
    name: string;
    setupScript?: string | undefined;
    vcpus?: number | null | undefined;
    repos: Array<{
      provider: string;
      repo: string;
    }>;
  },
): Promise<Workspace> {
  const recipe = normalizeWorkspaceRecipe(input);
  const executor = app.sql;
  const now = new Date();
  const id = randomUUID();

  try {
    await executor.transaction(async () => {
      const db = executor.db();
      await db.insert(juniorWorkspaces).values({
        id,
        name: recipe.name,
        setupScript: recipe.setupScript,
        vcpus: recipe.vcpus,
        createdAt: now,
        updatedAt: now,
      });
      await replaceWorkspaceRepos(db, id, recipe.repos);
    });
  } catch (error) {
    if (isPostgresErrorCode(error, UNIQUE_VIOLATION)) {
      throw new WorkspaceValidationError(
        `Workspace name already exists: ${recipe.name}`,
        "workspace_name_exists",
      );
    }
    throw error;
  }

  return (await getWorkspace(app, executor.db(), id))!;
}

/** Replace one install-wide Workspace recipe. */
export async function updateWorkspace(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  id: string,
  input: {
    name: string;
    setupScript?: string | undefined;
    vcpus?: number | null | undefined;
    repos: Array<{
      provider: string;
      repo: string;
    }>;
  },
): Promise<Workspace | undefined> {
  const recipe = normalizeWorkspaceRecipe(input);
  const executor = app.sql;
  const now = new Date();

  try {
    const result = await executor.transaction(async () => {
      const db = executor.db();
      const existingRows = await db
        .select()
        .from(juniorWorkspaces)
        .where(eq(juniorWorkspaces.id, id))
        .limit(1);
      const existing = existingRows[0];
      if (!existing) return undefined;
      const existingRepos = await loadWorkspaceRepos(db, id);
      // Snapshot contents do not depend on vCPUs, so a size change keeps them.
      const snapshotChanged =
        existing.setupScript !== recipe.setupScript ||
        !sameWorkspaceRepos(existingRepos, recipe.repos);
      const rows = await db
        .update(juniorWorkspaces)
        .set({
          name: recipe.name,
          setupScript: recipe.setupScript,
          vcpus: recipe.vcpus,
          updatedAt: now,
        })
        .where(eq(juniorWorkspaces.id, id))
        .returning();
      await replaceWorkspaceRepos(db, id, recipe.repos);
      const builderNames = snapshotChanged
        ? await clearWorkspaceSnapshots(db, id)
        : [];
      return { builderNames, workspace: rows[0] };
    });
    if (!result) return undefined;
    await cleanupSnapshotBuilders(app, id, result.builderNames);
  } catch (error) {
    if (isPostgresErrorCode(error, UNIQUE_VIOLATION)) {
      throw new WorkspaceValidationError(
        `Workspace name already exists: ${recipe.name}`,
        "workspace_name_exists",
      );
    }
    throw error;
  }

  return await getWorkspace(app, executor.db(), id);
}

/** Delete one install-wide Workspace recipe. */
export async function deleteWorkspace(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  id: string,
): Promise<boolean> {
  const executor = app.sql;
  const result = await executor.transaction(async () => {
    const db = executor.db();
    const builderNames = await clearWorkspaceSnapshots(db, id);
    const rows = await db
      .delete(juniorWorkspaces)
      .where(eq(juniorWorkspaces.id, id))
      .returning({ id: juniorWorkspaces.id });
    return { builderNames, deleted: rows.length > 0 };
  });
  await cleanupSnapshotBuilders(app, id, result.builderNames);
  return result.deleted;
}

export { WorkspaceValidationError };
