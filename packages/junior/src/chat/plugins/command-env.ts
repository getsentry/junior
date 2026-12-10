import {
  pluginEnvValue,
  type PluginEnvSource,
} from "@/chat/plugins/plugin-env";
import type { PluginManifest } from "@/chat/plugins/types";

const ENV_PLACEHOLDER_RE = /\$\{([A-Z_][A-Z0-9_]*)\}/g;

function resolveValue(
  app: PluginEnvSource,
  manifest: PluginManifest,
  value: string,
): string | undefined {
  let missing = false;
  const resolved = value.replace(ENV_PLACEHOLDER_RE, (match, name) => {
    const envName = name as string;
    const declaration = manifest.envVars?.[envName];
    if (!declaration || declaration.default !== undefined) {
      return match;
    }
    const hostValue = pluginEnvValue(app, envName);
    if (hostValue === undefined) {
      missing = true;
      return "";
    }
    return hostValue;
  });
  return missing ? undefined : resolved;
}

/** Resolve sandbox command env declared by a plugin manifest. */
export function resolvePluginCommandEnv(
  app: PluginEnvSource,
  manifest: PluginManifest,
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(manifest.commandEnv ?? {})) {
    const resolved = resolveValue(app, manifest, value);
    if (resolved === undefined) {
      continue;
    }
    env[key] = resolved;
  }
  return env;
}
