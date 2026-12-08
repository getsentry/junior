import type { AppContext, AppPaths } from "@/app/context-types";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import type { CredentialBroker } from "@/chat/credentials/broker";
import { logInfo, logWarn, setSpanAttributes } from "@/chat/logging";
import { parseInlinePluginManifest, parsePluginManifest } from "./manifest";
import { createOAuthBearerBroker } from "./auth/oauth-bearer-broker";
import { createApiHeadersBroker } from "./auth/api-headers-broker";
import { createWorkloadIdentityBroker } from "./auth/workload-identity-broker";
import { workloadIdentityKey } from "./workload-identity-manifest";
import {
  discoverInstalledPluginPackageContent,
  type InstalledPluginPackageContent,
  normalizePluginPackageNames,
} from "./package-discovery";
import type {
  InlinePluginManifestDefinition,
  PluginBrokerDeps,
  PluginCatalogConfig,
  PluginDefinition,
  OAuthProviderConfig,
  PluginRuntimeDependency,
  PluginRuntimePostinstallCommand,
} from "./types";

interface LoadedPluginState {
  domainToPlugin: Map<string, string>;
  packageSkillRoots: Set<string>;
  pluginConfigKeys: Set<string>;
  pluginDefinitions: PluginDefinition[];
  pluginMigrationRoots: Map<string, string>;
  pluginsByName: Map<string, PluginDefinition>;
  sandboxEnvToPlugin: Map<string, string>;
  signature: string;
  workloadIdentityToPlugin: Map<string, string>;
}

interface PluginCatalogSource {
  inlineManifests: InlinePluginManifestDefinition[];
  manifestRoots: string[];
  packagedSkillRoots: string[];
  packagedContent: InstalledPluginPackageContent;
  signature: string;
}

interface PluginCatalogRuntimeState {
  paths: Pick<AppPaths, "cwd" | "pluginRoots">;
  loadedPluginState?: LoadedPluginState;
  /** Plugins already logged, so a reload logs only new ones. */
  loggedPluginNames: Set<string>;
  pluginConfig?: PluginCatalogConfig | undefined;
}

export interface PluginCatalogRuntime {
  createBroker(
    app: Pick<AppContext, "config" | "state">,
    provider: string,
    deps: PluginBrokerDeps,
  ): CredentialBroker;
  getDefinition(provider: string): PluginDefinition | undefined;
  getDisplayName(provider: string): string | undefined;
  getForSkillPath(skillPath: string): PluginDefinition | undefined;
  getMcpProviders(): PluginDefinition[];
  getMigrationRoots(): { dir: string; pluginName: string }[];
  getOAuthConfig(provider: string): OAuthProviderConfig | undefined;
  getPackageContent(): InstalledPluginPackageContent;
  getProviders(): PluginDefinition[];
  getRuntimeDependencies(): PluginRuntimeDependency[];
  getRuntimePostinstall(): PluginRuntimePostinstallCommand[];
  getSignature(): string;
  getSkillRoots(): string[];
  isConfigKey(key: string): boolean;
  isProvider(provider: string): boolean;
  parseConfiguredInlineManifest(
    manifest: InlinePluginManifestDefinition["manifest"],
    dir: string,
  ): PluginDefinition["manifest"];
  setConfig(
    config: PluginCatalogConfig | undefined,
  ): PluginCatalogConfig | undefined;
}

function createLoadedPluginState(signature: string): LoadedPluginState {
  return {
    signature,
    pluginDefinitions: [],
    pluginMigrationRoots: new Map(),
    domainToPlugin: new Map(),
    pluginConfigKeys: new Set(),
    pluginsByName: new Map(),
    sandboxEnvToPlugin: new Map(),
    packageSkillRoots: new Set(),
    workloadIdentityToPlugin: new Map(),
  };
}

function providerDomains(manifest: PluginDefinition["manifest"]): string[] {
  return [
    ...new Set([
      ...(manifest.credentials?.domains ?? []),
      ...(manifest.domains ?? []),
    ]),
  ].sort((left, right) => left.localeCompare(right));
}

// Every plugin's command env merges into one Sandbox env, so a shared name
// would let one plugin silently overwrite another's value.
function sandboxEnvNames(manifest: PluginDefinition["manifest"]): string[] {
  return [
    ...new Set([
      ...Object.keys(manifest.commandEnv ?? {}),
      ...(manifest.credentials?.type === "oauth-bearer" &&
      manifest.credentials.authTokenEnv
        ? [manifest.credentials.authTokenEnv]
        : []),
    ]),
  ];
}

function registerPluginManifest(
  state: LoadedPluginState,
  manifest: PluginDefinition["manifest"],
  pluginDir: string,
  skillsDir?: string,
  migrationsDir?: string,
): void {
  if (state.pluginsByName.has(manifest.name)) {
    throw new Error(`Duplicate plugin name "${manifest.name}"`);
  }

  for (const domain of providerDomains(manifest)) {
    const owner = state.domainToPlugin.get(domain);
    if (owner) {
      throw new Error(
        `Duplicate provider domain "${domain}" in plugin "${manifest.name}" already declared by plugin "${owner}". Use plugins.manifests in PluginCatalogConfig to change one plugin's domains or credentials.`,
      );
    }
  }

  for (const name of sandboxEnvNames(manifest)) {
    const owner = state.sandboxEnvToPlugin.get(name);
    if (owner) {
      throw new Error(
        `Duplicate sandbox env var "${name}" in plugin "${manifest.name}" already declared by plugin "${owner}". Use plugins.manifests in PluginCatalogConfig to change one plugin's command env or credentials.`,
      );
    }
  }

  // All plugins federate as one Vercel principal. One identity per plugin
  // keeps a manifest from minting tokens for another plugin's identity.
  const identity =
    manifest.credentials?.type === "workload-identity"
      ? workloadIdentityKey(manifest.credentials)
      : undefined;
  const identityOwner = identity
    ? state.workloadIdentityToPlugin.get(identity)
    : undefined;
  if (identityOwner) {
    throw new Error(
      `Duplicate workload identity ${identity} in plugin "${manifest.name}" already declared by plugin "${identityOwner}"`,
    );
  }

  const definition: PluginDefinition = {
    manifest,
    dir: pluginDir,
    ...(migrationsDir ? { migrationsDir } : undefined),
    ...(skillsDir ? { skillsDir } : undefined),
  };

  state.pluginDefinitions.push(definition);
  state.pluginsByName.set(manifest.name, definition);
  if (definition.migrationsDir) {
    state.pluginMigrationRoots.set(manifest.name, definition.migrationsDir);
  }

  for (const key of manifest.configKeys) {
    state.pluginConfigKeys.add(key);
  }
  for (const domain of providerDomains(manifest)) {
    state.domainToPlugin.set(domain, manifest.name);
  }
  for (const name of sandboxEnvNames(manifest)) {
    state.sandboxEnvToPlugin.set(name, manifest.name);
  }
  if (identity) {
    state.workloadIdentityToPlugin.set(identity, manifest.name);
  }
}

function registerYamlPluginManifest(
  state: LoadedPluginState,
  raw: string,
  pluginDir: string,
  config: PluginCatalogConfig | undefined,
): void {
  const manifest = parsePluginManifest(raw, pluginDir, config);
  const candidateSkillsDir = path.join(pluginDir, "skills");
  const hasSkillsDir = (() => {
    try {
      return statSync(candidateSkillsDir).isDirectory();
    } catch {
      return false;
    }
  })();
  // Declarative manifests are manifest-only; code registrations claim migrations.
  registerPluginManifest(
    state,
    manifest,
    pluginDir,
    hasSkillsDir ? candidateSkillsDir : undefined,
  );
}

function normalizePluginRoots(roots: string[]): string[] {
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const root of roots) {
    const normalized = path.resolve(root);
    if (seen.has(normalized)) {
      continue;
    }
    seen.add(normalized);
    resolved.push(normalized);
  }

  return resolved;
}

function getPluginCatalogSource(
  runtime: PluginCatalogRuntimeState,
): PluginCatalogSource {
  const packagedContent = discoverConfiguredPluginPackageContent(runtime);
  const localRoots = normalizePluginRoots(runtime.paths.pluginRoots);
  const manifestRoots = normalizePluginRoots([
    ...localRoots,
    ...packagedContent.manifestRoots,
  ]);
  const packagedSkillRoots = normalizePluginRoots(packagedContent.skillRoots);

  const inlineManifests = runtime.pluginConfig?.inlineManifests ?? [];
  return {
    inlineManifests,
    manifestRoots,
    packagedSkillRoots,
    packagedContent,
    signature: JSON.stringify({
      inlineManifests,
      manifestRoots,
      packages: packagedContent.packages
        .map((pkg) => ({
          dir: path.resolve(pkg.dir),
          hasMigrationsDir: pkg.hasMigrationsDir,
          hasSkillsDir: pkg.hasSkillsDir,
          packageName: pkg.packageName,
        }))
        .sort((left, right) =>
          left.packageName.localeCompare(right.packageName),
        ),
      packagedSkillRoots,
      packageNames: [...packagedContent.packageNames].sort(),
      pluginConfig: runtime.pluginConfig ?? {},
    }),
  };
}

function normalizePluginCatalogConfig(
  config: PluginCatalogConfig | undefined,
): PluginCatalogConfig | undefined {
  if (!config) {
    return undefined;
  }

  return {
    inlineManifests: config.inlineManifests
      ? structuredClone(config.inlineManifests)
      : undefined,
    packages: normalizePluginPackageNames(config.packages),
    ...(config.manifests
      ? { manifests: structuredClone(config.manifests) }
      : undefined),
  };
}

function clonePluginCatalogConfig(
  config: PluginCatalogConfig | undefined,
): PluginCatalogConfig | undefined {
  if (!config) {
    return undefined;
  }

  return {
    ...(config.inlineManifests
      ? { inlineManifests: structuredClone(config.inlineManifests) }
      : undefined),
    packages: [...(config.packages ?? [])],
    ...(config.manifests
      ? { manifests: structuredClone(config.manifests) }
      : undefined),
  };
}

function packageContentByName(
  packagedContent: InstalledPluginPackageContent,
  packageName: string,
):
  | { dir: string; hasMigrationsDir: boolean; hasSkillsDir: boolean }
  | undefined {
  return packagedContent.packages.find(
    (pkg) => pkg.packageName === packageName,
  );
}

function registerInlineManifests(
  state: LoadedPluginState,
  source: PluginCatalogSource,
  config: PluginCatalogConfig | undefined,
  cwd: string,
): void {
  const migrationOwners = new Map<string, string>();
  for (const definition of source.inlineManifests) {
    const pkg = definition.packageName
      ? packageContentByName(source.packagedContent, definition.packageName)
      : undefined;
    const dir = pkg?.dir ?? definition.dir ?? cwd;
    const skillsDir =
      pkg?.hasSkillsDir ||
      (definition.dir &&
        statSync(path.join(dir, "skills"), {
          throwIfNoEntry: false,
        })?.isDirectory())
        ? path.join(dir, "skills")
        : undefined;
    const migrationsDir =
      pkg?.hasMigrationsDir &&
      statSync(path.join(pkg.dir, "migrations"), {
        throwIfNoEntry: false,
      })?.isDirectory()
        ? path.join(pkg.dir, "migrations")
        : undefined;
    const manifest = parseInlinePluginManifest(
      definition.manifest,
      dir,
      config,
    );
    if (migrationsDir) {
      const owner = migrationOwners.get(migrationsDir);
      if (owner) {
        throw new Error(
          `Plugin "${manifest.name}" cannot share migrations directory with plugin "${owner}"`,
        );
      }
      migrationOwners.set(migrationsDir, manifest.name);
    }
    registerPluginManifest(state, manifest, dir, skillsDir, migrationsDir);
  }
}

function discoverConfiguredPluginPackageContent(
  runtime: PluginCatalogRuntimeState,
): InstalledPluginPackageContent {
  return discoverInstalledPluginPackageContent(runtime.paths.cwd, {
    packageNames: runtime.pluginConfig?.packages,
  });
}

function buildLoadedPluginState(
  source: PluginCatalogSource,
  config: PluginCatalogConfig | undefined,
  cwd: string,
): LoadedPluginState {
  const state = createLoadedPluginState(source.signature);

  for (const skillRoot of source.packagedSkillRoots) {
    state.packageSkillRoots.add(skillRoot);
  }

  registerInlineManifests(state, source, config, cwd);

  const roots = source.manifestRoots;
  for (const pluginsRoot of roots) {
    let entries: string[];
    let rootStat: ReturnType<typeof statSync>;
    try {
      rootStat = statSync(pluginsRoot);
    } catch (error) {
      logWarn("plugin.root.read.failed", {
        "file.directory": pluginsRoot,
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
      continue;
    }
    if (rootStat.isDirectory()) {
      const manifestPath = path.join(pluginsRoot, "plugin.yaml");
      let hasRootManifest = false;
      try {
        hasRootManifest = statSync(manifestPath).isFile();
      } catch {
        hasRootManifest = false;
      }
      if (hasRootManifest) {
        const rawRootManifest = readFileSync(manifestPath, "utf8");
        registerYamlPluginManifest(state, rawRootManifest, pluginsRoot, config);
        continue;
      }
    }
    try {
      entries = readdirSync(pluginsRoot);
    } catch (error) {
      logWarn("plugin.root.read.failed", {
        "file.directory": pluginsRoot,
        "exception.message":
          error instanceof Error ? error.message : String(error),
      });
      continue;
    }

    for (const entry of entries.sort()) {
      const pluginDir = path.join(pluginsRoot, entry);
      try {
        const stat = statSync(pluginDir);
        if (!stat.isDirectory()) continue;
      } catch {
        continue;
      }

      const manifestPath = path.join(pluginDir, "plugin.yaml");
      let raw: string;
      try {
        raw = readFileSync(manifestPath, "utf8");
      } catch {
        continue; // No manifest — skip
      }

      registerYamlPluginManifest(state, raw, pluginDir, config);
    }
  }

  for (const name of Object.keys(config?.manifests ?? {})) {
    if (!state.pluginsByName.has(name)) {
      throw new Error(
        `plugins.manifests.${name} does not match a loaded plugin`,
      );
    }
  }

  return state;
}

function logLoadedPlugins(
  state: LoadedPluginState,
  loggedPluginNames: Set<string>,
): void {
  for (const plugin of [...state.pluginDefinitions].sort((left, right) =>
    left.manifest.name.localeCompare(right.manifest.name),
  )) {
    if (loggedPluginNames.has(plugin.manifest.name)) {
      continue;
    }
    loggedPluginNames.add(plugin.manifest.name);
    logInfo("plugin.manifest.loaded", {
      "app.plugin.name": plugin.manifest.name,
      "app.plugin.config_key_count": plugin.manifest.configKeys.length,
      "app.plugin.has_mcp": Boolean(plugin.manifest.mcp),
      "file.directory": plugin.dir,
      ...(plugin.skillsDir
        ? { "app.file.skill_directory": plugin.skillsDir }
        : undefined),
    });
  }
}

function ensurePluginsLoaded(
  runtime: PluginCatalogRuntimeState,
): LoadedPluginState {
  const source = getPluginCatalogSource(runtime);
  if (runtime.loadedPluginState?.signature === source.signature) {
    return runtime.loadedPluginState;
  }

  const state = buildLoadedPluginState(
    source,
    runtime.pluginConfig,
    runtime.paths.cwd,
  );
  runtime.loadedPluginState = state;
  logLoadedPlugins(state, runtime.loggedPluginNames);
  return state;
}

/**
 * Create a plugin catalog that reads local plugins from `paths.pluginRoots`
 * and resolves plugin packages from `paths.cwd`.
 */
export function createPluginCatalogRuntime(
  paths: Pick<AppPaths, "cwd" | "pluginRoots">,
): PluginCatalogRuntime {
  const runtime: PluginCatalogRuntimeState = {
    paths,
    loggedPluginNames: new Set(),
  };
  return {
    setConfig(config) {
      const previousConfig = clonePluginCatalogConfig(runtime.pluginConfig);
      runtime.pluginConfig = normalizePluginCatalogConfig(config);
      return previousConfig;
    },
    parseConfiguredInlineManifest(manifest, dir) {
      return parseInlinePluginManifest(manifest, dir, runtime.pluginConfig);
    },
    getPackageContent() {
      return discoverConfiguredPluginPackageContent(runtime);
    },
    getSignature() {
      return ensurePluginsLoaded(runtime).signature;
    },
    getProviders() {
      return [...ensurePluginsLoaded(runtime).pluginDefinitions];
    },
    getMigrationRoots() {
      const state = ensurePluginsLoaded(runtime);
      return [...state.pluginMigrationRoots.entries()]
        .map(([pluginName, dir]) => ({ pluginName, dir }))
        .sort((left, right) => left.pluginName.localeCompare(right.pluginName));
    },
    getMcpProviders() {
      return ensurePluginsLoaded(runtime).pluginDefinitions.filter((plugin) =>
        Boolean(plugin.manifest.mcp),
      );
    },
    getRuntimeDependencies() {
      const state = ensurePluginsLoaded(runtime);
      const seen = new Set<string>();
      const deps: PluginRuntimeDependency[] = [];
      for (const plugin of state.pluginDefinitions) {
        for (const dep of plugin.manifest.runtimeDependencies ?? []) {
          const key =
            dep.type === "npm"
              ? `${dep.type}:${dep.package}:${dep.version}`
              : "package" in dep
                ? `${dep.type}:package:${dep.package}`
                : `${dep.type}:url:${dep.url}:${dep.sha256}`;
          if (seen.has(key)) {
            continue;
          }
          seen.add(key);
          deps.push(dep);
        }
      }

      return deps.sort((left, right) => {
        if (left.type !== right.type) {
          return left.type.localeCompare(right.type);
        }
        const leftIdentity =
          "package" in left
            ? `package:${left.package}`
            : `url:${left.url}:${left.sha256}`;
        const rightIdentity =
          "package" in right
            ? `package:${right.package}`
            : `url:${right.url}:${right.sha256}`;
        if (leftIdentity !== rightIdentity) {
          return leftIdentity.localeCompare(rightIdentity);
        }
        if (left.type === "npm" && right.type === "npm") {
          return left.version.localeCompare(right.version);
        }
        return 0;
      });
    },
    getRuntimePostinstall() {
      const state = ensurePluginsLoaded(runtime);
      const commands: PluginRuntimePostinstallCommand[] = [];
      for (const plugin of state.pluginDefinitions) {
        for (const command of plugin.manifest.runtimePostinstall ?? []) {
          commands.push({
            cmd: command.cmd,
            ...(command.args ? { args: [...command.args] } : undefined),
            ...(command.sudo !== undefined
              ? { sudo: command.sudo }
              : undefined),
          });
        }
      }

      return commands;
    },
    getOAuthConfig(provider) {
      const plugin = ensurePluginsLoaded(runtime).pluginsByName.get(provider);
      if (!plugin?.manifest.oauth) return undefined;
      const oauth = plugin.manifest.oauth;
      return {
        clientIdEnv: oauth.clientIdEnv,
        clientSecretEnv: oauth.clientSecretEnv,
        authorizeEndpoint: oauth.authorizeEndpoint,
        tokenEndpoint: oauth.tokenEndpoint,
        ...(oauth.scope ? { scope: oauth.scope } : undefined),
        ...(oauth.authorizeParams
          ? { authorizeParams: { ...oauth.authorizeParams } }
          : undefined),
        ...(oauth.tokenAuthMethod
          ? { tokenAuthMethod: oauth.tokenAuthMethod }
          : undefined),
        ...(oauth.pkce ? { pkce: true } : undefined),
        ...(oauth.tokenExtraHeaders
          ? { tokenExtraHeaders: { ...oauth.tokenExtraHeaders } }
          : undefined),
        ...(oauth.treatEmptyScopeAsUnreported
          ? { treatEmptyScopeAsUnreported: true }
          : undefined),
        callbackPath: `/api/oauth/callback/${plugin.manifest.name}`,
      };
    },
    getSkillRoots() {
      const state = ensurePluginsLoaded(runtime);
      return [
        ...new Set([
          ...state.pluginDefinitions.flatMap((plugin) =>
            plugin.skillsDir ? [plugin.skillsDir] : [],
          ),
          ...state.packageSkillRoots,
        ]),
      ];
    },
    getForSkillPath(skillPath) {
      const state = ensurePluginsLoaded(runtime);
      const resolvedSkillPath = path.resolve(skillPath);

      return state.pluginDefinitions.find((plugin) => {
        if (!plugin.skillsDir) {
          return false;
        }
        const resolvedSkillsDir = path.resolve(plugin.skillsDir);
        return (
          resolvedSkillPath === resolvedSkillsDir ||
          resolvedSkillPath.startsWith(`${resolvedSkillsDir}${path.sep}`)
        );
      });
    },
    getDefinition(provider) {
      return ensurePluginsLoaded(runtime).pluginsByName.get(provider);
    },
    getDisplayName(provider) {
      return ensurePluginsLoaded(runtime).pluginsByName.get(provider)?.manifest
        .displayName;
    },
    isProvider(provider) {
      return ensurePluginsLoaded(runtime).pluginsByName.has(provider);
    },
    isConfigKey(key) {
      return ensurePluginsLoaded(runtime).pluginConfigKeys.has(key);
    },
    createBroker(app, provider, deps) {
      const plugin = ensurePluginsLoaded(runtime).pluginsByName.get(provider);
      if (!plugin) {
        throw new Error(`Unknown plugin provider: "${provider}"`);
      }

      const { credentials, name } = plugin.manifest;
      if (!credentials && !plugin.manifest.apiHeaders) {
        throw new Error(
          `Provider "${name}" has no credentials or API headers configured`,
        );
      }
      let broker: CredentialBroker;

      if (!credentials) {
        broker = createApiHeadersBroker(app, plugin.manifest);
      } else if (credentials.type === "workload-identity") {
        broker = createWorkloadIdentityBroker(
          app,
          plugin.manifest,
          credentials,
        );
      } else {
        broker = createOAuthBearerBroker(
          app,
          plugin.manifest,
          credentials,
          deps,
        );
      }

      setSpanAttributes({
        "app.plugin.name": name,
        "app.plugin.has_oauth": Boolean(plugin.manifest.oauth),
      });

      return broker;
    },
  };
}
