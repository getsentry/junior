import type { BaseContext } from "@/base-context";
import type { PluginsContext } from "@/chat/plugins/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import { throwApiError } from "@/operations/http";
import { logException } from "@/chat/logging";
import {
  create as createSnapshotProfile,
  hash as workspaceProfileHash,
} from "@/chat/sandbox/snapshot/profile";
import { getCachedSnapshot } from "@/chat/sandbox/snapshot/resolve";
import { SANDBOX_RUNTIME } from "@/chat/sandbox/snapshot/runtime";
import { workspaceRepoCheckoutPath } from "@/chat/sandbox/workspaces/checkout-path";
import { WorkspaceValidationError } from "@/chat/sandbox/workspaces/store";
import type { Workspace } from "@/chat/sandbox/workspaces/types";

function snapshotView(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SandboxContext,
  workspace: Workspace,
) {
  const recorded = workspace.snapshot;
  if (!recorded) return null;
  const profileHash = workspaceProfileHash(app, SANDBOX_RUNTIME, workspace);
  if (!profileHash || recorded.profileHash !== profileHash) return null;
  return {
    id: recorded.id,
    generatedAt: recorded.generatedAt.toISOString(),
    buildDurationMs: recorded.buildDurationMs,
    sizeBytes: recorded.sizeBytes,
  };
}

export async function baselineSnapshotReport(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SandboxContext,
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
    logException(error, "sandbox.baseline_snapshot.read.failed");
    return null;
  }
}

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

export function workspaceDetailReport(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SandboxContext,
  workspace: Workspace,
) {
  return {
    ...workspaceReport(workspace),
    snapshot: snapshotView(app, workspace),
  };
}

export function throwWorkspaceInputError(error: unknown): never {
  if (error instanceof WorkspaceValidationError) {
    throwApiError(400, error.message, error);
  }
  throw error;
}
