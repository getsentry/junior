/** Report Workspace recipes the way the Workspace operations return them. */
import type { AppContext } from "@/app/context-types";
import { throwApiError } from "@/api/http";
import { logException } from "@/chat/logging";
import {
  create as createSnapshotProfile,
  hash as workspaceProfileHash,
} from "@/chat/sandbox/snapshot/profile";
import { getCachedSnapshot } from "@/chat/sandbox/snapshot/resolve";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { workspaceRepoCheckoutPath } from "./checkout-path";
import { WorkspaceValidationError } from "./store";
import type { Workspace } from "./types";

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

/** Read the baseline Sandbox snapshot, or null when there is none. */
export async function baselineSnapshotReport(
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

/** Report a Workspace recipe without its snapshot. */
export function workspaceReport(workspace: Workspace) {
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

/** Report a Workspace recipe with the snapshot that matches its profile. */
export function workspaceDetailReport(
  app: Pick<
    AppContext,
    "catalog" | "config" | "plugins" | "sandboxProvider" | "sql" | "state"
  >,
  workspace: Workspace,
) {
  return {
    ...workspaceReport(workspace),
    snapshot: snapshotView(app, workspace),
  };
}

/** Turn a recipe validation error into a 400 response, and rethrow others. */
export function throwWorkspaceInputError(error: unknown): never {
  if (error instanceof WorkspaceValidationError) {
    throwApiError(400, error.message, error);
  }
  throw error;
}
