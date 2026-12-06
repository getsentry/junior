/** Own the Workspace recipe operations. */
import type { AppContext } from "@/app/context-types";
import { logException } from "@/chat/logging";
import { getSandboxResources } from "@/chat/sandbox/resources";
import {
  create as createSnapshotProfile,
  hash as workspaceProfileHash,
} from "@/chat/sandbox/snapshot/profile";
import { getCachedSnapshot } from "@/chat/sandbox/snapshot/resolve";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { workspaceRepoCheckoutPath } from "@/chat/workspaces/checkout-path";
import {
  createWorkspace,
  deleteWorkspace,
  getWorkspace,
  listWorkspaces,
  updateWorkspace,
  WorkspaceValidationError,
} from "@/chat/workspaces/store";
import type { Workspace } from "@/chat/workspaces/types";
import * as z from "zod";
import { throwApiError } from "../http";
import { defineOperation, type SignedInOperation } from "../operation";
import {
  deleteWorkspaceResponseSchema,
  workspaceBodySchema,
  workspaceListSchema,
  workspaceParamsSchema,
  workspaceSchema,
} from "../schema/workspace";

function snapshotView(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  workspace: Workspace,
) {
  const recorded = workspace.snapshot;
  if (!recorded) return null;
  const profileHash = workspaceProfileHash(app, SANDBOX_RUNTIME, workspace);
  // Hide a recorded snapshot when the recipe no longer matches its profile.
  if (!profileHash || recorded.profileHash !== profileHash) return null;
  return {
    id: recorded.id,
    generatedAt: recorded.generatedAt.toISOString(),
    buildDurationMs: recorded.buildDurationMs,
    sizeBytes: recorded.sizeBytes,
  };
}

async function baselineSnapshotView(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
) {
  try {
    const profile = createSnapshotProfile(app, SANDBOX_RUNTIME);
    if (!profile) return null;
    const cached = await getCachedSnapshot(app, profile.hash);
    if (!cached) return null;
    return {
      id: cached.snapshotId,
      generatedAt: new Date(cached.createdAtMs).toISOString(),
      buildDurationMs: cached.buildDurationMs,
      dependencyCount: cached.dependencyCount,
    };
  } catch (error) {
    // Baseline summary is optional. Do not fail Workspace recipe admin on
    // Redis.
    logException(error, "sandbox.baseline_snapshot.read.failed");
    return null;
  }
}

function view(workspace: Workspace) {
  return {
    id: workspace.id,
    name: workspace.name,
    setupScript: workspace.setupScript,
    vcpus: workspace.vcpus,
    repos: workspace.repos.map((repo) => ({
      provider: repo.provider,
      repo: repo.repo,
      checkoutPath: workspaceRepoCheckoutPath(repo.repo),
    })),
    snapshot: null,
  };
}

function detailView(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  workspace: Workspace,
) {
  return {
    ...view(workspace),
    snapshot: snapshotView(app, workspace),
  };
}

function handleValidationError(error: unknown): never {
  if (error instanceof WorkspaceValidationError) {
    throwApiError(400, error.message, error);
  }
  throw error;
}

const readAnnotations = {
  destructiveHint: false,
  idempotentHint: true,
  readOnlyHint: true,
} as const;

/** List the Workspace recipes and the baseline Sandbox snapshot. */
export const listWorkspacesOperation = defineOperation({
  name: "listWorkspaces",
  description:
    "List the workspace recipes, the baseline sandbox snapshot, and the default sandbox vCPUs.",
  input: z.object({}),
  output: workspaceListSchema,
  annotations: readAnnotations,
  run: async (_viewer, _input, { app }) => {
    const [baselineSnapshot, workspaces] = await Promise.all([
      baselineSnapshotView(app),
      listWorkspaces(app.sql.db()),
    ]);
    return {
      baselineSnapshot,
      defaultVcpus: getSandboxResources(app)?.vcpus ?? null,
      workspaces: workspaces.map(view),
    };
  },
  api: { method: "GET", path: "/api/workspaces" },
});

/** Create one Workspace recipe. */
export const createWorkspaceOperation = defineOperation({
  name: "createWorkspace",
  description: "Create a workspace recipe.",
  input: workspaceBodySchema,
  output: workspaceSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: false,
    readOnlyHint: false,
  },
  run: async (_viewer, input, { app }) => {
    try {
      return view(await createWorkspace(app, input));
    } catch (error) {
      handleValidationError(error);
    }
  },
  api: { method: "POST", path: "/api/workspaces", status: 201 },
});

/** Read one Workspace recipe with its current snapshot. */
export const getWorkspaceOperation = defineOperation({
  name: "getWorkspace",
  description: "Read one workspace recipe and its current sandbox snapshot.",
  input: workspaceParamsSchema,
  output: workspaceSchema,
  annotations: readAnnotations,
  run: async (_viewer, { id }, { app }) => {
    const workspace = await getWorkspace(app, app.sql.db(), id);
    if (!workspace) throwApiError(404, "Workspace not found.");
    return detailView(app, workspace);
  },
  api: { method: "GET", path: "/api/workspaces/:id" },
});

/** Replace one Workspace recipe. */
export const updateWorkspaceOperation = defineOperation({
  name: "updateWorkspace",
  description: "Replace one workspace recipe.",
  input: workspaceBodySchema.merge(workspaceParamsSchema),
  output: workspaceSchema,
  annotations: {
    destructiveHint: false,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (_viewer, { id, ...input }, { app }) => {
    try {
      const workspace = await updateWorkspace(app, id, input);
      if (!workspace) throwApiError(404, "Workspace not found.");
      return view(workspace);
    } catch (error) {
      handleValidationError(error);
    }
  },
  api: { method: "PUT", path: "/api/workspaces/:id" },
});

/** Delete one Workspace recipe. */
export const deleteWorkspaceOperation = defineOperation({
  name: "deleteWorkspace",
  description: "Delete one workspace recipe.",
  input: workspaceParamsSchema,
  output: deleteWorkspaceResponseSchema,
  annotations: {
    destructiveHint: true,
    idempotentHint: true,
    readOnlyHint: false,
  },
  run: async (_viewer, { id }, { app }) => {
    if (!(await deleteWorkspace(app, id))) {
      throwApiError(404, "Workspace not found.");
    }
    return { deleted: true as const };
  },
  api: { method: "DELETE", path: "/api/workspaces/:id" },
});

/** Every Workspace recipe operation. */
export const workspaceOperations: readonly SignedInOperation[] = [
  listWorkspacesOperation,
  createWorkspaceOperation,
  getWorkspaceOperation,
  updateWorkspaceOperation,
  deleteWorkspaceOperation,
];
