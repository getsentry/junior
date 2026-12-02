/**
 * Build checks that the plugins createApp() registers match the plugins that
 * juniorNitro() bundled.
 */
import type { PluginCatalogConfig } from "@/chat/plugins/types";
import type { PluginRegistration } from "@sentry/junior-plugin-api";

/** Report whether the app config names any plugin manifests or packages. */
export function hasConfiguredPluginCatalog(
  config: PluginCatalogConfig | undefined,
): boolean {
  if (!config) {
    return false;
  }

  return Boolean(
    config.inlineManifests?.length ||
    config.packages?.length ||
    Object.keys(config.manifests ?? {}).length,
  );
}

function pluginPackageNames(config: PluginCatalogConfig | undefined): string[] {
  return config?.packages ?? [];
}

/** Fail when createApp() registers a plugin package that the build left out. */
export function validateBuildIncludesPluginPackages(
  pluginConfig: PluginCatalogConfig | undefined,
  virtualConfig: { plugins?: PluginCatalogConfig | undefined } | undefined,
): void {
  if (!virtualConfig?.plugins) {
    return;
  }
  const bundled = new Set(pluginPackageNames(virtualConfig.plugins));
  const missing = pluginPackageNames(pluginConfig).filter(
    (packageName) => !bundled.has(packageName),
  );
  if (missing.length === 0) {
    return;
  }
  throw new Error(
    `createApp() registered plugin package(s) not bundled by juniorNitro(): ${missing.join(", ")}. Point juniorNitro({ plugins: "./plugins" }) at the runtime plugin module or pass the same defineJuniorPlugins(...) set to juniorNitro({ plugins }) and createApp({ plugins }).`,
  );
}

/** Fail when the build bundles plugin runtime code that createApp() omits. */
export function validateBuildIncludesPluginRuntimeRegistrations(
  runtimeRegistrations: PluginRegistration[],
  virtualConfig: { pluginRuntimeRegistrations: string[] } | undefined,
): void {
  const bundledRuntimeRegistrations =
    virtualConfig?.pluginRuntimeRegistrations ?? [];
  if (bundledRuntimeRegistrations.length === 0) {
    return;
  }

  const registered = new Set(
    runtimeRegistrations.map((plugin) => plugin.manifest.name),
  );
  const missing = bundledRuntimeRegistrations.filter(
    (pluginName) => !registered.has(pluginName),
  );
  if (missing.length === 0) {
    return;
  }

  throw new Error(
    `createApp() is missing plugin registration(s) with runtime code bundled by juniorNitro(): ${missing.join(", ")}. Pass a runtime-safe plugin module to juniorNitro({ plugins: "./plugins" }) or pass the same defineJuniorPlugins(...) set to createApp({ plugins }).`,
  );
}
