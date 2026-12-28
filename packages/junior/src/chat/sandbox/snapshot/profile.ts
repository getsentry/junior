import type { PluginsContext } from "@/chat/plugins/context";
import type { SandboxContext } from "@/chat/sandbox/context";
import type { BaseContext } from "@/base-context";
import { createHash } from "node:crypto";
import type { Workspace } from "@/chat/sandbox/workspaces/types";
import type {
  PluginRuntimeDependency,
  PluginRuntimePostinstallCommand,
} from "@/chat/plugins/types";
import {
  GLOBAL_RUNTIME_DEPENDENCIES,
  GLOBAL_RUNTIME_POSTINSTALL,
} from "@/chat/sandbox/runtime-dependencies";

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

function compareCodePoints(left: string, right: string): number {
  if (left < right) return -1;
  if (left > right) return 1;
  return 0;
}

function workspaceRecipe(workspace: Workspace) {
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

export function create(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SandboxContext,
  runtime: string,
  workspace?: Workspace,
): Profile | null {
  const declared = {
    dependencies: mergeDependencies([
      ...GLOBAL_RUNTIME_DEPENDENCIES,
      ...app.catalog.getRuntimeDependencies(),
    ]),
    postinstall: [
      ...GLOBAL_RUNTIME_POSTINSTALL,
      ...app.catalog.getRuntimePostinstall(),
    ],
  };
  const { dependencies, postinstall } =
    app.sandboxProvider.selectSnapshotRuntime?.(declared) ?? declared;
  const pluginPostinstall = postinstall.filter(
    (command) => !GLOBAL_RUNTIME_POSTINSTALL.includes(command),
  );
  if (dependencies.length === 0 && postinstall.length === 0 && !workspace) {
    return null;
  }

  const { rebuildEpoch } = app.config.sandbox.snapshot;
  const floating =
    dependencies.some((dependency) => isFloating(dependency)) ||
    pluginPostinstall.length > 0 ||
    Boolean(workspace);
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

export function hash(
  app: Pick<BaseContext, "config" | "sql" | "state"> &
    Pick<PluginsContext, "plugins" | "catalog"> &
    SandboxContext,
  runtime: string,
  workspace?: Workspace,
): string | undefined {
  return create(app, runtime, workspace)?.hash;
}

export function isStale(
  app: Pick<BaseContext, "config">,
  profile: Profile,
  createdAtMs: number,
): boolean {
  if (!profile.floating) {
    return false;
  }
  const maxAgeMs = app.config.sandbox.snapshot.floatingMaxAgeMs;
  return maxAgeMs === 0 || Date.now() - createdAtMs > maxAgeMs;
}
