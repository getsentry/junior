import type { AppContext } from "@/app/context-types";
import { createHash } from "node:crypto";
import { getChatConfig } from "@/chat/config";
import type { Workspace } from "@/chat/workspaces/types";
import { getAppContext } from "@/app/context";
import type {
  PluginRuntimeDependency,
  PluginRuntimePostinstallCommand,
} from "@/chat/plugins/types";
import {
  GLOBAL_RUNTIME_DEPENDENCIES,
  GLOBAL_RUNTIME_POSTINSTALL,
} from "@/chat/sandbox/runtime-dependencies";
import { getSandboxProvider } from "@/chat/sandbox/provider";

const VERSION = 1;

export type Profile = {
  hash: string;
  dependencyCount: number;
  floating: boolean;
  dependencies: PluginRuntimeDependency[];
  postinstall: PluginRuntimePostinstallCommand[];
};

function isExactNpmVersion(version: string): boolean {
  return /^\d+\.\d+\.\d+(?:[-+][a-z0-9.]+)?$/i.test(version.trim());
}

function isFloating(dep: PluginRuntimeDependency): boolean {
  return dep.type === "npm" && !isExactNpmVersion(dep.version);
}

/**
 * Merge dependencies for one global install, rejecting competing npm versions.
 */
function mergeDependencies(
  dependencies: PluginRuntimeDependency[],
): PluginRuntimeDependency[] {
  const seen = new Set<string>();
  const npmVersions = new Map<string, string>();
  const merged: PluginRuntimeDependency[] = [];

  for (const dependency of dependencies) {
    const key =
      dependency.type === "npm"
        ? `${dependency.type}:${dependency.package}:${dependency.version}`
        : "package" in dependency
          ? `${dependency.type}:package:${dependency.package}`
          : `${dependency.type}:url:${dependency.url}:${dependency.sha256}`;
    if (seen.has(key)) {
      continue;
    }
    seen.add(key);

    if (dependency.type === "npm") {
      const version = npmVersions.get(dependency.package);
      if (version !== undefined && version !== dependency.version) {
        throw new Error(
          `Conflicting runtime dependency versions for ${dependency.package}: ${version} and ${dependency.version}`,
        );
      }
      npmVersions.set(dependency.package, dependency.version);
    }

    merged.push(dependency);
  }

  return merged;
}

/** Locale-independent string order for stable profile hashes. */
function compareCodePoints(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function workspaceRecipe(workspace: Workspace) {
  // Sort repos so profile hashes stay stable when query order differs.
  const repos = [...workspace.repos]
    .map(({ provider, repo }) => ({
      provider,
      repo,
    }))
    .sort((left, right) => {
      const provider = compareCodePoints(left.provider, right.provider);
      if (provider !== 0) return provider;
      return compareCodePoints(left.repo, right.repo);
    });
  return {
    id: workspace.id,
    repos,
    setupScript: workspace.setupScript,
  };
}

/** Build the complete profile that selects one reusable sandbox snapshot. */
export function create(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  runtime: string,
  workspace?: Workspace,
): Profile | null {
  const declared = {
    dependencies: mergeDependencies([
      ...GLOBAL_RUNTIME_DEPENDENCIES,
      ...getAppContext().catalog.getRuntimeDependencies(),
    ]),
    postinstall: [
      ...GLOBAL_RUNTIME_POSTINSTALL,
      ...getAppContext().catalog.getRuntimePostinstall(),
    ],
  };
  const { dependencies, postinstall } =
    getSandboxProvider(app).selectSnapshotRuntime?.(declared) ?? declared;
  const pluginPostinstall = postinstall.filter(
    (command) => !GLOBAL_RUNTIME_POSTINSTALL.includes(command),
  );
  if (dependencies.length === 0 && postinstall.length === 0 && !workspace) {
    return null;
  }

  const { rebuildEpoch } = getChatConfig().sandbox.snapshot;
  // Plugin postinstall commands may fetch mutable artifacts, so profiles
  // containing them expire on the same schedule as floating npm selectors.
  const floating =
    dependencies.some((dependency) => isFloating(dependency)) ||
    pluginPostinstall.length > 0 ||
    Boolean(workspace);
  // Omit workspace when unset so base profiles keep pre-workspace hashes.
  const hash = createHash("sha256")
    .update(
      JSON.stringify({
        version: VERSION,
        runtime,
        rebuildEpoch,
        dependencies,
        postinstall,
        ...(workspace ? { workspace: workspaceRecipe(workspace) } : undefined),
      }),
    )
    .digest("hex");

  return {
    hash,
    dependencyCount: dependencies.length,
    floating,
    dependencies,
    postinstall,
  };
}

/** Return the current dependency profile hash without building its snapshot. */
export function hash(
  app: Pick<AppContext, "catalog" | "config" | "plugins" | "sql" | "state">,
  runtime: string,
  workspace?: Workspace,
): string | undefined {
  return create(app, runtime, workspace)?.hash;
}

/** Decide whether a cached snapshot has outlived a floating profile. */
export function isStale(profile: Profile, createdAtMs: number): boolean {
  if (!profile.floating) {
    return false;
  }
  const maxAgeMs = getChatConfig().sandbox.snapshot.floatingMaxAgeMs;
  return maxAgeMs === 0 || Date.now() - createdAtMs > maxAgeMs;
}
