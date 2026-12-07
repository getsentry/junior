// The plugin env group: the env vars that `loadConfig` received, for the
// names that only plugin manifests know, such as OAuth client secrets. Other
// code reads its own typed config group.
import * as z from "zod";
import type { Env } from "@/config/fields";

/** Env vars by name, read once when the app loads its config. */
export const pluginEnvSchema = z.record(z.string(), z.string()).default({});

/** Copy the set env vars, so later env changes do not reach the app. */
export function readPluginEnv(env: Env): Record<string, string> {
  const values: Record<string, string> = {};
  for (const [name, value] of Object.entries(env)) {
    if (value !== undefined) {
      values[name] = value;
    }
  }
  return values;
}
